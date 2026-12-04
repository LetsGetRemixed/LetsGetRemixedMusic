# Remixed

A local music player for Windows. Point it at the music on your computer, build playlists, and shrink it down to a small always-on-top mini player whenever you want it out of the way.

## Features

- **Your own files** – add folders (scanned recursively) or individual files, or drag them onto the window. Reads tags and cover art from MP3, FLAC, WAV, OGG, Opus, M4A/AAC and WebM audio.
- **Library views** – Songs (sortable), Albums, Artists, Favorites, and search across everything.
- **Your album order** – drag albums around the Albums page to arrange them however you like. Albums you add later go at the end, and "Reset to A–Z" puts everything back in alphabetical order.
- **Song order inside an album** – open an album and drag songs like a playlist. New songs from a rescan go at the end until you move them. "Reset track order" restores disc and track numbers from the file tags.
- **Album name and cover** – rename an album or choose your own cover image from the ⋯ menu on the album page, or by right‑clicking an album on the Albums grid. This only changes how Remixed displays the album; your music files are not modified.
- **Playlists** – create, rename and delete; drag songs to reorder them; drag playlists to reorder the sidebar; drag songs onto a playlist to add them.
- **Queue** – "Play next" / "Add to queue", with a panel to reorder, remove or jump to upcoming songs.
- **Playback** – play/pause, previous/next, seek, volume and mute, shuffle, repeat all / repeat one. Works with your keyboard's media keys.
- **Mini player** – one click (or `Ctrl+M`) swaps the full window for a compact player you can drag anywhere on the desktop. Music keeps playing through the switch. The pin button toggles always-on-top.
- **Picks up where you left off** – the queue, position, volume and window placement are restored on launch.

## Running it

Requires [Node.js](https://nodejs.org/) 20 or newer.

```sh
npm install
npm start
```

## Building the installer

```sh
npm run dist
```

This produces a Windows installer in `dist/`. Running it installs Remixed with Start menu and desktop shortcuts.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `Ctrl+→` / `Ctrl+←` | Next / previous song |
| `→` / `←` | Seek forward / back 5 seconds |
| `M` | Mute |
| `Ctrl+M` | Toggle the mini player |
| `Ctrl+F` or `/` | Search |
| `↑` / `↓`, `Shift+↑/↓` | Move / extend the selection |
| `Enter` | Play the selected song |
| `Ctrl+A` | Select all |
| `Delete` | Remove the selection from the playlist or Favorites page you're on; elsewhere, from the library (asks first) |
| `Alt+←` / `Alt+→` | Back / forward |

## Where things are stored

Remixed never modifies or moves your music files. Its own data lives in `%APPDATA%\Remixed`:

- `library.json` – the songs it knows about
- `state.json` – playlists, favorites, album and track order, settings
- `covers/` – cached album art

Removing a song from the library only removes it from Remixed; the file stays on disk.

## Project layout

```
src/main/        Electron main process: window, file scanning, storage
src/renderer/    The interface (plain HTML, CSS and ES modules; no build step)
scripts/         make-icon.js regenerates the app icon from the SVG logo
```

Icons are from [Lucide](https://lucide.dev) (ISC licence).
