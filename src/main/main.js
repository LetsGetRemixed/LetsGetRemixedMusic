// Main process: owns the single window (which morphs between the full app and
// the mini player), serves the UI and audio over a private app:// scheme, and
// exposes the library to the renderer over IPC.

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, screen, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Library, AUDIO_EXTENSIONS } = require('./library');

const HOST = 'remixed';
const APP_URL = `app://${HOST}/ui/index.html`;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.png');

const MAIN_DEFAULT = { width: 1240, height: 800 };
const MAIN_MIN = { width: 940, height: 600 };
const MINI_SIZE = { width: 460, height: 140 };
const MINI_MARGIN = 24;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.weba': 'audio/webm',
  '.webm': 'audio/webm',
};

// Must happen before the app is ready. "standard" + "secure" give the UI a real
// origin; "stream" lets <audio> seek through our range responses.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let win = null;
let library = null;
let windowStateFile = null;
let windowState = {};
let mode = 'main';
let revealTimer = null;

const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));

// ---------------------------------------------------------------------------
// app:// protocol
// ---------------------------------------------------------------------------

function notFound() {
  return new Response('Not found', { status: 404 });
}

/** A web ReadableStream over a file, with backpressure and safe cancellation. */
function fileStream(filePath, options) {
  const source = fs.createReadStream(filePath, options);
  let finished = false;
  return new ReadableStream({
    start(controller) {
      source.on('data', (chunk) => {
        if (finished) return;
        try {
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        } catch {
          finished = true;
          source.destroy();
          return;
        }
        if (controller.desiredSize !== null && controller.desiredSize <= 0) source.pause();
      });
      source.on('end', () => {
        if (finished) return;
        finished = true;
        controller.close();
      });
      source.on('error', (err) => {
        if (finished) return;
        finished = true;
        controller.error(err);
      });
    },
    pull() {
      source.resume();
    },
    cancel() {
      finished = true;
      source.destroy();
    },
  });
}

async function serveFile(filePath, request) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    return notFound();
  }
  if (!stat.isFile()) return notFound();

  const size = stat.size;
  const headers = {
    'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };

  const range = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get('range') || '').trim());
  if (range && (range[1] !== '' || range[2] !== '')) {
    let start;
    let end;
    if (range[1] === '') {
      // "bytes=-N": the last N bytes
      start = Math.max(0, size - Number(range[2]));
      end = size - 1;
    } else {
      start = Number(range[1]);
      end = range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    return new Response(fileStream(filePath, { start, end }), {
      status: 206,
      headers: {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': String(end - start + 1),
      },
    });
  }

  if (size === 0) return new Response(null, { status: 200, headers });
  return new Response(fileStream(filePath), {
    status: 200,
    headers: { ...headers, 'Content-Length': String(size) },
  });
}

function registerProtocol() {
  protocol.handle('app', async (request) => {
    let url;
    let parts;
    try {
      url = new URL(request.url);
      parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      return notFound();
    }
    if (url.host !== HOST) return notFound();
    const [area, ...rest] = parts;

    if (area === 'ui') {
      const target = path.resolve(RENDERER_DIR, ...rest);
      if (!target.startsWith(RENDERER_DIR + path.sep)) return notFound();
      return serveFile(target, request);
    }
    if (area === 'media' && rest.length === 1) {
      // Audio is addressed by track id, so the page can only ever read library files.
      const track = library.getTrack(rest[0]);
      return track ? serveFile(track.path, request) : notFound();
    }
    if (area === 'art' && rest.length === 1) {
      return serveFile(path.join(library.coversDir, path.basename(rest[0])), request);
    }
    return notFound();
  });
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function loadWindowState() {
  try {
    windowState = JSON.parse(fs.readFileSync(windowStateFile, 'utf8')) || {};
  } catch {
    windowState = {};
  }
}

function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  if (mode === 'mini') {
    const { x, y } = win.getBounds();
    windowState.miniPos = { x, y };
  } else {
    windowState.bounds = win.getNormalBounds();
    windowState.maximized = win.isMaximized();
  }
  try {
    fs.writeFileSync(windowStateFile, JSON.stringify(windowState));
  } catch (err) {
    console.error(`Could not save window state: ${err.message}`);
  }
}

/** Saved bounds are only reused if they still land on a connected display. */
function initialBounds() {
  const saved = windowState.bounds;
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const area = screen.getDisplayMatching(saved).workArea;
    const width = clamp(saved.width, MAIN_MIN.width, area.width);
    const height = clamp(saved.height, MAIN_MIN.height, area.height);
    return {
      width,
      height,
      x: clamp(saved.x, area.x, area.x + area.width - width),
      y: clamp(saved.y, area.y, area.y + area.height - height),
    };
  }
  const area = screen.getPrimaryDisplay().workArea;
  return {
    width: Math.min(MAIN_DEFAULT.width, area.width),
    height: Math.min(MAIN_DEFAULT.height, area.height),
  };
}

function miniPosition() {
  const saved = windowState.miniPos;
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const area = screen.getDisplayMatching({ ...saved, ...MINI_SIZE }).workArea;
    return {
      x: clamp(saved.x, area.x, area.x + area.width - MINI_SIZE.width),
      y: clamp(saved.y, area.y, area.y + area.height - MINI_SIZE.height),
    };
  }
  const area = screen.getDisplayMatching(win.getBounds()).workArea;
  return {
    x: area.x + area.width - MINI_SIZE.width - MINI_MARGIN,
    y: area.y + area.height - MINI_SIZE.height - MINI_MARGIN,
  };
}

function reveal() {
  clearTimeout(revealTimer);
  revealTimer = null;
  if (win && !win.isDestroyed()) win.setOpacity(1);
}

/**
 * Morph the window between the full app and the mini player. Audio lives in
 * this window's page, so playback carries on uninterrupted. The window is made
 * transparent while it changes shape; the renderer calls reveal() once it has
 * drawn the new layout (with a timer as a safety net).
 */
function setMode(next) {
  if (!win || win.isDestroyed() || next === mode) return mode;
  win.setOpacity(0);
  clearTimeout(revealTimer);
  revealTimer = setTimeout(reveal, 500);

  if (next === 'mini') {
    if (win.isFullScreen()) win.setFullScreen(false);
    windowState.maximized = win.isMaximized();
    windowState.bounds = win.getNormalBounds();
    if (windowState.maximized) win.unmaximize();
    mode = 'mini';
    win.setMinimumSize(MINI_SIZE.width, MINI_SIZE.height);
    win.setBounds({ ...miniPosition(), ...MINI_SIZE });
    win.setResizable(false);
    win.setMaximizable(false);
    win.setAlwaysOnTop(windowState.miniOnTop !== false, 'floating');
  } else {
    const { x, y } = win.getBounds();
    windowState.miniPos = { x, y };
    mode = 'main';
    win.setAlwaysOnTop(false);
    win.setResizable(true);
    win.setMaximizable(true);
    win.setBounds(initialBounds());
    win.setMinimumSize(MAIN_MIN.width, MAIN_MIN.height);
    if (windowState.maximized) win.maximize();
  }
  return mode;
}

function createWindow() {
  loadWindowState();
  win = new BrowserWindow({
    ...initialBounds(),
    minWidth: MAIN_MIN.width,
    minHeight: MAIN_MIN.height,
    frame: false,
    show: false,
    backgroundColor: '#07050c',
    title: 'Remixed',
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep timers running at full speed while minimised so playback state stays in sync.
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => {
    if (windowState.maximized) win.maximize();
    win.show();
  });

  const sendMaximized = () => {
    if (!win.isDestroyed()) win.webContents.send('win:maximized', win.isMaximized());
  };
  win.on('maximize', sendMaximized);
  win.on('unmaximize', sendMaximized);
  win.on('close', () => {
    saveWindowState();
    library.flush();
  });
  win.on('closed', () => {
    win = null;
  });

  // The UI is a single page; nothing should ever navigate away or open windows.
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        win.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  }

  win.loadURL(APP_URL);
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function sendScanProgress(payload) {
  if (win && !win.isDestroyed()) win.webContents.send('library:scan-progress', payload);
}

function registerIpc() {
  ipcMain.handle('library:load', () => ({
    tracks: library.allTracks(),
    folders: library.folders,
    state: library.readState(),
    miniOnTop: windowState.miniOnTop !== false,
  }));

  ipcMain.handle('library:add-folder', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Add a music folder',
      properties: ['openDirectory', 'multiSelections'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return library.addPaths(result.filePaths, sendScanProgress);
  });

  ipcMain.handle('library:add-files', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Add music files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Audio', extensions: [...AUDIO_EXTENSIONS].map((ext) => ext.slice(1)) },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return library.addPaths(result.filePaths, sendScanProgress);
  });

  ipcMain.handle('library:add-paths', (_event, paths) => {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : [];
    if (!list.length) return null;
    return library.addPaths(list, sendScanProgress);
  });

  ipcMain.handle('library:rescan', () => {
    if (!library.folders.length) return null;
    return library.rescanFolders(sendScanProgress);
  });

  ipcMain.on('library:cancel-scan', () => library.cancelScan());

  ipcMain.handle('library:remove', (_event, ids) => {
    library.removeTracks(Array.isArray(ids) ? ids : []);
  });

  ipcMain.on('library:update-track', (_event, id, patch) => {
    library.updateTrack(id, patch || {});
  });

  ipcMain.on('library:show-in-folder', (_event, id) => {
    const track = library.getTrack(id);
    if (track) shell.showItemInFolder(track.path);
  });

  ipcMain.handle('library:import-cover', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose album art',
      properties: ['openFile'],
      filters: [
        { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    try {
      return await library.importCoverFromFile(result.filePaths[0]);
    } catch (err) {
      console.error(`Could not import cover: ${err.message}`);
      return null;
    }
  });

  ipcMain.on('state:save', (_event, state) => {
    try {
      library.writeState(state);
    } catch (err) {
      console.error(`Could not save state: ${err.message}`);
    }
  });
  // Used on window unload, where an async message could be lost.
  ipcMain.on('state:save-sync', (event, state) => {
    try {
      library.writeState(state);
      event.returnValue = true;
    } catch (err) {
      console.error(`Could not save state: ${err.message}`);
      event.returnValue = false;
    }
  });

  ipcMain.on('win:minimize', () => win && win.minimize());
  ipcMain.on('win:toggle-maximize', () => {
    if (!win || mode !== 'main') return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('win:close', () => win && win.close());
  ipcMain.handle('win:set-mode', (_event, next) => setMode(next === 'mini' ? 'mini' : 'main'));
  ipcMain.on('win:reveal', reveal);
  ipcMain.on('win:set-mini-on-top', (_event, onTop) => {
    windowState.miniOnTop = Boolean(onTop);
    if (win && mode === 'mini') win.setAlwaysOnTop(windowState.miniOnTop, 'floating');
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    const dataDir = app.getPath('userData');
    fs.mkdirSync(dataDir, { recursive: true });
    windowStateFile = path.join(dataDir, 'window.json');
    library = new Library(dataDir);
    library.load();

    Menu.setApplicationMenu(null);
    registerProtocol();
    registerIpc();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
