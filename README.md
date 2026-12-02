<h1 align="center">Kiroku Note</h1>

<p align="center">
  <strong>A fast, local-first Japanese immersion, mining, and study suite.</strong><br>
  Mine words from web pages, anime, and manga in seconds — study with built-in Kanji Mastery, N5–N1 Grammar, and SRS — with optional free cloud tracking and optional Anki sync.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Version-2.1.0-informational.svg" alt="Version 2.1.0">
  <img src="https://img.shields.io/badge/Local--First-SQLite%20%2B%20FastAPI-success.svg" alt="Local-First">
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20Chromium%20%7C%20PWA-lightgrey.svg" alt="Platform">
</p>

---

## Why Kiroku Note?

Most Japanese mining setups require gluing together 4–5 separate tools, external dictionary servers, and manual Anki templates before you can even save your first word. **Kiroku Note** unifies the entire workflow into one local-first system:

- **Your data stays yours:** Local SQLite is the single source of truth. Works completely offline.
- **Zero-dependency dictionary & JLPT:** Built-in `YomitanService` + `kiroku_dict.sqlite` and local JLPT tagging—no external dictionary server required.
- **Anki is optional:** Study directly inside Kiroku Note's Desktop/PWA workspace, or sync cards to Anki Desktop via AnkiConnect whenever you want.
- **Optional free cloud tracking:** Opt in to free cloud sync & progress tracking across Desktop and Web/PWA, or keep everything 100% local.

---

## Table of Contents

- [Feature List](#feature-list)
  - [Browser Extension (Chromium MV3 Side Panel)](#browser-extension-chromium-mv3-side-panel)
  - [Desktop App & PWA Study Workspace](#desktop-app--pwa-study-workspace)
  - [Local Backend, OCR & AI](#local-backend-ocr--ai)
  - [Optional Free Cloud Tracking & Sync](#optional-free-cloud-tracking--sync)
- [Architecture](#architecture)
- [Quick Start](#quick-start)
- [Developer Setup](#developer-setup)
- [Project Structure](#project-structure)
- [Third-Party Notices](#third-party-notices)
- [License](#license)

---

## Feature List

### Browser Extension (Chromium MV3 Side Panel)
- **Text Mining:** Highlight any Japanese word or sentence on any webpage, auto-enrich with readings, definitions, and JLPT level, edit in the side panel, and save in one click.
- **Video Mining & Jimaku Subtitles:** Fetch Japanese subtitles via built-in Jimaku integration, search subtitle cues (`cue-search`), track missed words (`missed-words`), and capture timestamped audio/screenshots.
- **Quick Add & Card Editor:** Instant word lookup, live card preview, annotations, and mining history right inside the side panel.
- **Ask AI:** Get context-aware nuance, grammar, and meaning breakdowns for any mined sentence without leaving the page.

### Desktop App & PWA Study Workspace
- **Kanji Mastery:** Dedicated Kanji view and interactive Kanji drawer for focused character study.
- **N5–N1 Grammar Library:** Structured grammar reference and practice views.
- **Study & SRS Review Player:** Built-in review player, study bursts, and PDF/study-material import.
- **Vocab Inventory & Watchlists:** Browse mined vocabulary, review mining history, and prepare with watch primers.
- **Built-in Immersion Readers & Anime Tracking:** Manga reader with OCR support (`manga`), anime tracking and theater mode (`anime`, `theater`), and study notes (`notes`).
- **Home & Stats:** Daily study overview, streaks, and progress analytics.

### Local Backend, OCR & AI
- **FastAPI + SQLite Core:** Fast local API on port `21828` managing cards, study state, dictionaries, and media.
- **Optional Local OCR:** Extract Japanese text from manga panels (integrated with the Manga reader) and images via `ocr_server/` (port `21829`).
- **Optional LLM Enrichment:** Connect local or cloud LLMs (e.g., Groq, Gemini) for card nuance and sentence explanations.
- **Optional AnkiConnect Sync:** Push mined cards directly to Anki Desktop (`:8765`, add-on `2055492159`) when Anki is running.

### Optional Free Cloud Tracking & Sync
- **Free Opt-In Cloud Sync:** Back up and sync your study progress and tracking across Desktop and PWA/Web (`worker/` + `kiroku_cloud_queue/`).
- **100% Optional:** Disabled by default—use Kiroku Note purely locally with zero account required.

---

## Architecture

```text
+-------------------+        :21828        +------------------------+        :8765        +------------------+
|  Chromium MV3     | -------------------> |  Kiroku Note Backend   | ------------------> |  Anki Desktop    |
|  Side Panel       |                      |  (FastAPI + SQLite)    |     (optional)      |  (AnkiConnect)   |
+-------------------+                      +------------------------+                     +------------------+
                                              |         |         |
+-------------------+        :21828           |         |         +---> Local OCR (:21829, optional)
|  Electron Desktop | ------------------------+         |
|  & PWA Workspace  |                                   +---> Local / Cloud LLM (optional)
+-------------------+                                   |
                                                        +---> Free Cloud Sync (opt-in)
```

---

## Quick Start

### 1. Windows Installer (Recommended)

1. Download the latest `Kiroku-Note-Setup-*.exe` from the [Releases](https://github.com/Rhythm-Kachhwaha/kiroku-note/releases) page.
2. Run the installer. If Windows SmartScreen appears, click **More info** -> **Run anyway**.
3. Launch **Kiroku Note** from the Start Menu. The local backend starts on port `21828`.

### 2. Browser Extension (Chromium)

Works on **Chrome**, **Brave**, **Edge**, **Vivaldi**, and **Opera**.

1. Download `KirokuNote-extension-*.zip` from [Releases](https://github.com/Rhythm-Kachhwaha/kiroku-note/releases) and extract it to a permanent folder (or use the `extension/` folder included with the Windows install).
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
5. Pin **Kiroku Note** to your toolbar.

### 3. Optional Integrations

- **Anki Desktop + AnkiConnect:** Install [Anki](https://apps.ankiweb.net/) and the [AnkiConnect](https://ankiweb.net/shared/info/2055492159) add-on (`2055492159`) if you want to sync cards to Anki.
- **Local OCR:** Set up `ocr_server/` for manga and image text extraction on port `21829`.

---

## Developer Setup

### Prerequisites

- **Python** 3.11+
- **Node.js** 20+ and **npm**

### Running Locally

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Rhythm-Kachhwaha/kiroku-note.git
   cd kiroku-note
   ```

2. **Install Python dependencies & start the backend:**
   ```bash
   pip install -r backend/requirements.txt
   python run_backend.py
   ```

3. **Install Node dependencies & run the Desktop app:**
   ```bash
   npm install
   npm run dev:desktop
   ```

4. **Load the Extension:**
   Load `extension/` as an unpacked extension in your Chromium browser.

### Running Tests

```bash
# Run all test suites
npm test

# Backend only
npm run test:backend

# Extension only
npm run test:ext

# Desktop only
npm run test:desktop
```

---

## Project Structure

```text
kiroku-note/
├── backend/              # FastAPI server, SQLite models, dictionary & study services
├── desktop/              # Electron desktop shell and UI views
├── extension/            # Chromium MV3 extension & modular sidepanel
├── kiroku_cloud_queue/   # Cloud sync queue service
├── kiroku_dictionary/    # Dictionary tooling and builders
├── ocr_server/           # Optional local OCR service
├── public/               # Built PWA assets
├── worker/               # Cloudflare Worker entrypoints
├── docs/                 # Architecture maps, specs, and references
└── tools/                # Build, test, and packaging scripts
```

---

## Third-Party Notices

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and license details for bundled and pinned dependencies (including SudachiPy, Sudachi dictionaries, and pypdf).

---

## License

This project is licensed under the [MIT License](LICENSE).
