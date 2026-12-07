<div align="center">

<img src="img/logo.svg" width="84" height="84" alt="download-manager logo" />

<h1>download-manager</h1>

<p>
  <strong>An open-source Download Manager extension for Chromium-based browsers (Chrome / Microsoft Edge)</strong><br />
  <sub>Manifest V3 · Svelte 5 · Zero runtime dependencies · Zero telemetry · 13 external downloader presets</sub>
</p>

<p>
  <a href="https://github.com/xinghaix/download-manager/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/xinghaix/download-manager/ci.yml?branch=master&style=flat-square&label=CI" alt="CI" /></a>
  <a href="https://github.com/xinghaix/download-manager/releases"><img src="https://img.shields.io/github/v/release/xinghaix/download-manager.svg?include_prereleases&style=flat-square" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Svelte-5-ff3e00.svg?style=flat-square" alt="Svelte 5" />
  <a href="https://github.com/xinghaix/download-manager/blob/master/LICENSE"><img src="https://img.shields.io/github/license/xinghaix/download-manager?style=flat-square" alt="License" /></a>
</p>

<p>
  <a href="https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei"><img src="https://img.shields.io/chrome-web-store/v/ofpglhlcdbjdhlacgbljnildhajfmlei.svg?style=flat-square&label=Chrome%20Web%20Store" alt="Chrome Web Store Version" /></a>
  <a href="https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei"><img src="https://img.shields.io/chrome-web-store/users/ofpglhlcdbjdhlacgbljnildhajfmlei.svg?style=flat-square&label=Users" alt="Chrome Web Store Users" /></a>
  <a href="https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei"><img src="https://img.shields.io/chrome-web-store/rating/ofpglhlcdbjdhlacgbljnildhajfmlei.svg?style=flat-square&label=Rating" alt="Chrome Web Store Rating" /></a>
</p>

<p>
  <a href="https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=blue&label=Microsoft%20Edge%20Add-ons&query=$.version&prefix=v&url=https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/dppelgknofnkccigopomkbdedbkkcbgh" alt="Microsoft Edge Version" /></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=brightgreen&label=Users&query=$.activeInstallCount&url=https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/dppelgknofnkccigopomkbdedbkkcbgh" alt="Microsoft Edge Users" /></a>
  <a href="https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh"><img src="https://img.shields.io/badge/dynamic/json?style=flat-square&color=green&label=Rating&query=$.averageRating&suffix=%2F5&url=https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/dppelgknofnkccigopomkbdedbkkcbgh" alt="Microsoft Edge Rating" /></a>
</p>

<p>
  <a href="../README.md">简体中文</a> · <strong>English</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#installation">Installation</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#external-downloaders">External Downloaders</a> ·
  <a href="Privacy_EN.md">Privacy Policy</a>
</p>

</div>

Click the toolbar icon to manage all your downloads cleanly without native download shelf or bubble distractions. Now with built-in support for **13 external downloaders** — including **Aria2, Motrix, Gopeed, Synology NAS, qBittorrent, and Transmission** — letting you monitor browser and third-party downloads together in one fast popup.

## Installation

- **Chrome Web Store**: [Install from Chrome Web Store](https://chrome.google.com/webstore/detail/download-manager/ofpglhlcdbjdhlacgbljnildhajfmlei)
- **Microsoft Edge Add-ons**: [Install from Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/dppelgknofnkccigopomkbdedbkkcbgh)
- **GitHub Releases (Offline Package)**: Download `download-manager-<version>.zip` from [Releases](https://github.com/xinghaix/download-manager/releases), extract it, and load it unpacked via your browser's Extensions page (Developer Mode)

> Requires Chromium 109+. Default popup shortcut is `Alt+X` (customizable in your browser's extension shortcuts page).

## Screenshots

<table>
  <tr>
    <td align="center"><strong>Popup (Light · Merged External Progress)</strong></td>
    <td align="center"><strong>Popup (Dark · Compact View)</strong></td>
  </tr>
  <tr>
    <td align="center"><img src="img/Popup_EN.png" width="360" alt="Popup Light Mode with External Downloaders" /></td>
    <td align="center"><img src="img/Popup_dark_EN.png" width="360" alt="Popup Dark Compact Mode" /></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><strong>External Downloaders Hub (6 Panel Sync + 7 Send-Only)</strong></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><img src="img/External_EN.png" width="760" alt="External Downloaders Settings Page" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Settings Page</strong></td>
    <td align="center"><strong>Appearance &amp; Theme Live Preview</strong></td>
  </tr>
  <tr>
    <td align="center"><img src="img/Settings_EN.png" width="440" alt="Settings Page" /></td>
    <td align="center"><img src="img/Theme_EN.png" width="440" alt="Theme Live Preview" /></td>
  </tr>
</table>

## Features

### Download Panel & Interactions

- **Real-Time Progress & Speed Tracking**: Dynamic toolbar icon progress ring and badge count, plus per-item percentage ring, transferred size, speed, and ETA (polling can be disabled to minimize CPU usage during heavy downloads)
- **Full Download Controls & Batch Actions**: Open file, show in folder, pause, resume, cancel, delete, or retry individual downloads; top toolbar offers batch Pause/Resume/Cancel All and filtered cleanup (Clear list, Delete all from disk, Clear failed/missing/completed)
- **Manual Download & Instant Search**: Filter downloads in real time (with quick clear button) and paste one or more URLs to start downloads manually (press Enter to submit, with optional external downloader target selection)
- **Compact Card Mode & Quick Link Copy**: Display download URLs in cards (left-click to open, right-click to copy) or hide the URL row for a compact `58px` two-line layout with an automatic quick Copy Link button on hover
- **Fast Rendering on Large Histories**: Virtual list rendering and incremental projection updates keep the popup snappy even with thousands of historical download items

### Smart Management & Safety

- **External Downloader Hub**: Supports 13 mainstream downloaders and custom protocols with both unified live progress sync and one-way task forwarding (see [External Downloaders](#external-downloaders) below)
- **Automatic File Routing Rules**: Route downloads into subfolders under your default Downloads directory by source domain or file extension with configurable rule precedence; disabled by default and registers `onDeterminingFilename` only on demand to avoid rename conflicts with other download extensions
- **Safety & Confirmation Controls**: Dangerous download review (`Keep` / `Discard`), optional delete confirmation, optional pre-download confirmation dialog, and optional "Save As" folder prompt (`saveAs`)
- **Web Context Menu & Notifications**: Toggle right-click quick download entries independently for Links, Images, Audio, and Video; independent toggles for Start, Complete, and Warning desktop notifications and local sound alerts with configurable duration, stack limit, and persistent display

### Themes & Privacy

- **Themes & Deep Customization**: Auto Light/Dark appearance across toolbar icon, popup, and options page; built-in Basic, GitHub, Claude, and Terminal theme presets with live preview; customizable toolbar icon colors, popup dimensions, and custom popup header button visibility and drag-and-drop ordering
- **Optional Settings Sync & Zero Telemetry**: Optional `chrome.storage.sync` preference sync (can be turned off anytime for local-only storage), with zero third-party telemetry or data collection — see [Privacy Policy](Privacy_EN.md)

## External Downloaders

A dedicated **External Downloaders** page is built into Options. **When disabled, the UI stays completely native and zero host permissions are requested.** When enabled, 13 protocol presets are clearly divided into two capability tiers:

| Mode | Supported Presets | Capabilities |
| --- | --- | --- |
| **Panel Sync (6)** | `Aria2`, `Motrix`, `Gopeed`, `Synology NAS (Download Station)`, `qBittorrent`, `Transmission` | Polls progress on demand (1.5s) while the popup is open and merges tasks into the panel, with source filtering, Pause/Resume/Remove controls, save-path copy, and quick WebUI launch |
| **Send-Only (7)** | `AB Download Manager`, `JDownloader 2`, `Custom Webhook`, `Thunder`, `Downie`, `Folx`, `Custom Scheme` | One-way forwarding via HTTP/REST or local OS URL schemes without progress polling overhead |

- **Flexible Forwarding Entry Points**: Forward from individual download cards, batch-select multiple browser downloads in the popup header, pick a target in the New Download dialog, or push directly from web page context menus (with configurable post-forward action for active downloads: Keep / Pause / Cancel)
- **Single-Origin Permissions & Local Credential Isolation**: Uses `optional_host_permissions` to request access strictly for each configured origin (revocable in one click); tokens, passwords, custom auth headers, and verification status are **stored exclusively in `chrome.storage.local` and never synced**
- **Verification & Graceful Fallback**: Only verified targets appear in web context menus; if an external app is uninstalled, changes port/protocol, fails auth, or loses permission, its context menu entry is hidden automatically with a recovery notification offering one-click "Download in browser" or "Fix settings"

## Supported Languages (19 Locales)

`English`, `简体中文`, `繁體中文`, `日本語`, `한국어`, `Deutsch`, `Français`, `Español`, `Español (Latinoamérica)`, `Italiano`, `Português (Brasil)`, `Nederlands`, `Polski`, `Русский`, `Українська`, `Türkçe`, `Bahasa Indonesia`, `Tiếng Việt`, `ไทย`

All localization files live in `public/_locales/*/messages.json`. Pull requests and issues with translation improvements are always welcome.

## Build & Package

Requires **Node.js 22+** (built with Vite 8 + Svelte 5 and zero runtime dependencies):

```bash
# Install dependencies
npm ci

# Run linter
npm run lint

# Build production extension into dist/
npm run build
```

## Privacy, Security & Feedback

- **Privacy Policy**: [Privacy_EN.md](Privacy_EN.md)
- **Security Policy**: [SECURITY.md](../SECURITY.md)
- **Issues & Feature Requests**: Open an issue on [GitHub Issues](https://github.com/xinghaix/download-manager/issues)
- **License**: Licensed under [GPL-3.0](../LICENSE)
