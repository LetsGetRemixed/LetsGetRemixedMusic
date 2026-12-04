// Library storage and scanning. Runs in the main process.
//
// Two JSON files live in the app's data directory:
//   library.json - every track we know about, plus the folders the user added
//   state.json   - playlists, favorites and settings (owned by the renderer)
// Album art is extracted once and cached as JPEGs in covers/.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { nativeImage } = require('electron');

const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.flac', '.wav', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.weba', '.webm',
]);
const FOLDER_ART_NAMES = ['cover', 'folder', 'front', 'album', 'albumart'];
const FOLDER_ART_EXTENSIONS = ['.jpg', '.jpeg', '.png'];
const COVER_SIZE = 600;
const SCAN_CONCURRENCY = 6;
const PROGRESS_BATCH = 40;

function isAudioFile(filePath) {
  return AUDIO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function trackIdFor(filePath) {
  // Windows paths are case-insensitive, so the same file must always hash the same.
  const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
}

function readJson(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch {
    // Keep the unreadable file around instead of silently overwriting it.
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
    } catch {
      /* nothing more we can do */
    }
    console.error(`Could not parse ${file}; moved it to ${backup}`);
    return fallback;
  }
}

function writeJsonAtomicSync(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

/** Guess artist/title from a file name when the file has no tags. */
function guessFromFileName(filePath) {
  let name = path.basename(filePath, path.extname(filePath));
  name = name.replace(/_/g, ' ').trim();
  const withoutNumber = name.replace(/^\d{1,3}\s*[-.)]?\s+/, '');
  if (withoutNumber) name = withoutNumber;
  const split = name.split(' - ');
  if (split.length >= 2) {
    return { artist: split[0].trim(), title: split.slice(1).join(' - ').trim() };
  }
  return { artist: '', title: name };
}

class Library {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.coversDir = path.join(dataDir, 'covers');
    this.libraryFile = path.join(dataDir, 'library.json');
    this.stateFile = path.join(dataDir, 'state.json');
    this.tracks = new Map();
    this.folders = [];
    this.knownCovers = new Set();
    this.coverJobs = new Map();
    this.saveTimer = null;
    this.scanChain = Promise.resolve();
    this.cancelRequested = false;
    this.metadataModule = null;
  }

  load() {
    fs.mkdirSync(this.coversDir, { recursive: true });
    const data = readJson(this.libraryFile, { tracks: [], folders: [] });
    for (const track of data.tracks || []) {
      if (track && track.id && track.path) this.tracks.set(track.id, track);
    }
    this.folders = Array.isArray(data.folders) ? data.folders : [];
    try {
      for (const name of fs.readdirSync(this.coversDir)) this.knownCovers.add(name);
    } catch {
      /* covers dir is created above; an unreadable one just means no cache */
    }
  }

  getTrack(id) {
    return this.tracks.get(id);
  }

  allTracks() {
    return [...this.tracks.values()];
  }

  readState() {
    return readJson(this.stateFile, {});
  }

  writeState(state) {
    writeJsonAtomicSync(this.stateFile, state);
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 500);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    writeJsonAtomicSync(this.libraryFile, { tracks: this.allTracks(), folders: this.folders });
  }

  flush() {
    if (this.saveTimer) this.saveNow();
  }

  cancelScan() {
    this.cancelRequested = true;
  }

  /**
   * Add files and/or folders to the library. Folders are walked recursively.
   * Scans are serialised so two overlapping requests can't double-add a file.
   */
  addPaths(paths, onProgress) {
    const run = () => this.scan(paths, onProgress);
    const result = this.scanChain.then(run, run);
    this.scanChain = result.catch(() => {});
    return result;
  }

  rescanFolders(onProgress) {
    return this.addPaths(this.folders.slice(), onProgress);
  }

  async scan(paths, onProgress) {
    this.cancelRequested = false;
    const report = (payload) => {
      if (onProgress) onProgress(payload);
    };
    report({ phase: 'finding', done: 0, total: 0, tracks: [] });

    const files = [];
    const seen = new Set();
    const pushFile = (file) => {
      const id = trackIdFor(file);
      if (seen.has(id)) return;
      seen.add(id);
      files.push(file);
    };

    for (const entry of paths) {
      if (this.cancelRequested) break;
      let stat;
      try {
        stat = await fsp.stat(entry);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        const resolved = path.resolve(entry);
        if (!this.folders.some((f) => trackIdFor(f) === trackIdFor(resolved))) {
          this.folders.push(resolved);
        }
        await this.walk(resolved, pushFile);
      } else if (stat.isFile() && isAudioFile(entry)) {
        pushFile(path.resolve(entry));
      }
    }

    const fresh = files.filter((file) => !this.tracks.has(trackIdFor(file)));
    const total = fresh.length;
    const added = [];
    let failed = 0;
    let done = 0;
    let batch = [];
    const folderArtCache = new Map();

    const worker = async () => {
      while (fresh.length && !this.cancelRequested) {
        const file = fresh.shift();
        try {
          const track = await this.readTrack(file, folderArtCache);
          this.tracks.set(track.id, track);
          added.push(track);
          batch.push(track);
        } catch (err) {
          failed += 1;
          console.error(`Could not read ${file}: ${err.message}`);
        }
        done += 1;
        if (batch.length >= PROGRESS_BATCH || done === total) {
          report({ phase: 'reading', done, total, tracks: batch });
          batch = [];
        }
      }
    };
    await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
    if (batch.length) report({ phase: 'reading', done, total, tracks: batch });

    this.saveNow();
    const result = {
      added: added.length,
      alreadyInLibrary: files.length - total,
      failed,
      cancelled: this.cancelRequested,
    };
    report({ phase: 'done', done, total, tracks: [], result });
    return result;
  }

  async walk(root, onFile) {
    const pending = [root];
    while (pending.length && !this.cancelRequested) {
      const dir = pending.pop();
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue; // unreadable folder (permissions, vanished drive, ...)
      }
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        // Symlinks and junctions report neither, which keeps us out of cycles.
        if (entry.isDirectory()) pending.push(full);
        else if (entry.isFile() && isAudioFile(entry.name)) onFile(full);
      }
    }
  }

  async readTrack(file, folderArtCache) {
    if (!this.metadataModule) this.metadataModule = await import('music-metadata');
    const mm = this.metadataModule;

    const { common = {}, format = {} } = await mm.parseFile(file, { duration: false });
    // No recognisable audio container means this isn't really a music file
    // (a renamed document, a failed download...), whatever its extension says.
    if (!format.container) throw new Error('not a recognised audio file');

    // Untagged files are fine: fall back to what the file name tells us.
    const guess = guessFromFileName(file);
    const artist = (common.artist || guess.artist || '').trim();
    let art = null;
    const picture = mm.selectCover(common.picture);
    if (picture && picture.data && picture.data.length) {
      art = await this.storeCover(Buffer.from(picture.data), picture.format);
    }
    if (!art) art = await this.folderArt(path.dirname(file), folderArtCache);

    return {
      id: trackIdFor(file),
      path: file,
      title: (common.title || guess.title || path.basename(file)).trim(),
      artist: artist || 'Unknown Artist',
      album: (common.album || '').trim() || 'Unknown Album',
      // Left empty when untagged; albums are then grouped by folder instead.
      albumArtist: (common.albumArtist || '').trim(),
      year: common.year || null,
      trackNo: common.trackNumber || null,
      discNo: common.discNumber || null,
      genre: (common.genres && common.genres[0]) || '',
      duration: Number.isFinite(format.duration) ? format.duration : 0,
      art,
      addedAt: Date.now(),
    };
  }

  /** Save cover art (downscaled) once per unique image; returns its file name. */
  storeCover(buffer, format) {
    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 20);
    // Tracks from one album are read concurrently; share a single write between them.
    if (this.coverJobs.has(hash)) return this.coverJobs.get(hash);
    const job = this.writeCover(hash, buffer, format).finally(() => this.coverJobs.delete(hash));
    this.coverJobs.set(hash, job);
    return job;
  }

  async writeCover(hash, buffer, format) {
    const jpegName = `${hash}.jpg`;
    if (this.knownCovers.has(jpegName)) return jpegName;

    let image = nativeImage.createFromBuffer(buffer);
    if (!image.isEmpty()) {
      const { width, height } = image.getSize();
      if (Math.max(width, height) > COVER_SIZE) {
        image =
          width >= height
            ? image.resize({ width: COVER_SIZE, quality: 'best' })
            : image.resize({ height: COVER_SIZE, quality: 'best' });
      }
      await fsp.writeFile(path.join(this.coversDir, jpegName), image.toJPEG(88));
      this.knownCovers.add(jpegName);
      return jpegName;
    }

    // A format Electron can't decode here (e.g. WebP/GIF): keep the original bytes.
    const ext = /png/i.test(format) ? '.png' : /gif/i.test(format) ? '.gif' : /webp/i.test(format) ? '.webp' : null;
    if (!ext) return null;
    const rawName = `${hash}${ext}`;
    if (!this.knownCovers.has(rawName)) {
      await fsp.writeFile(path.join(this.coversDir, rawName), buffer);
      this.knownCovers.add(rawName);
    }
    return rawName;
  }

  /** Look for cover.jpg / folder.png and friends next to the audio files. */
  /** Copy an image from disk into the covers cache; returns its file name. */
  async importCoverFromFile(filePath) {
    const buffer = await fsp.readFile(filePath);
    return this.storeCover(buffer, path.extname(filePath));
  }

  async folderArt(dir, cache) {
    if (cache.has(dir)) return cache.get(dir);
    const lookup = (async () => {
      let names;
      try {
        names = await fsp.readdir(dir);
      } catch {
        return null;
      }
      const match = names.find((name) => {
        const ext = path.extname(name).toLowerCase();
        const base = path.basename(name, path.extname(name)).toLowerCase();
        return FOLDER_ART_EXTENSIONS.includes(ext) && FOLDER_ART_NAMES.includes(base);
      });
      if (!match) return null;
      try {
        const buffer = await fsp.readFile(path.join(dir, match));
        return await this.storeCover(buffer, path.extname(match));
      } catch {
        return null;
      }
    })();
    cache.set(dir, lookup);
    return lookup;
  }

  updateTrack(id, patch) {
    const track = this.tracks.get(id);
    if (!track) return;
    if (Number.isFinite(patch.duration) && patch.duration > 0) track.duration = patch.duration;
    if (typeof patch.missing === 'boolean') {
      if (patch.missing) track.missing = true;
      else delete track.missing;
    }
    this.scheduleSave();
  }

  removeTracks(ids) {
    for (const id of ids) this.tracks.delete(id);
    this.saveNow();
    this.pruneCovers();
  }

  /** Delete cached cover files that no remaining track refers to. */
  pruneCovers() {
    const used = new Set();
    for (const track of this.tracks.values()) if (track.art) used.add(track.art);
    const edits = this.readState().albumEdits;
    if (edits && typeof edits === 'object') {
      for (const edit of Object.values(edits)) if (edit && edit.art) used.add(edit.art);
    }
    for (const name of [...this.knownCovers]) {
      if (used.has(name)) continue;
      this.knownCovers.delete(name);
      fsp.unlink(path.join(this.coversDir, name)).catch(() => {});
    }
  }
}

module.exports = { Library, AUDIO_EXTENSIONS };
