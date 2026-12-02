<h1 align="center">Kiroku Note</h1>

<p align="center">
  <strong>A fast, local-first Japanese vocabulary, grammar, and sentence mining companion.</strong><br>
  Capture context from web pages, video, or manga, enrich locally with dictionary &amp; JLPT data, study in the desktop/PWA workspace, and optionally sync to Anki.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/Version-2.1.0-informational.svg" alt="Version 2.1.0">
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20Chromium%20%7C%20Web-lightgrey.svg" alt="Platform">
</p>

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Key Features](#key-features)
- [Quick Start](#quick-start)
  - [1. Windows Installer (Recommended)](#1-windows-installer-recommended)
  - [2. Browser Extension (Chromium)](#2-browser-extension-chromium)
  - [3. Optional Integrations](#3-optional-integrations)
- [Developer Setup](#developer-setup)
  - [Prerequisites](#prerequisites)
  - [Running Locally](#running-locally)
  - [Running Tests](#running-tests)
- [Project Structure](#project-structure)
- [Privacy & Local-First Design](#privacy--local-first-design)
- [Third-Party Notices](#third-party-notices)
- [License](#license)

---

## Overview

Kiroku Note is a local-first Japanese learning and mining suite built around a local SQLite database as the single source of truth. It combines:

- **Desktop App (Electron):** Full study workspace with Kanji Mastery, Grammar reference & drills, Vocab inventory, Manga/Anime/Theater readers, and stats.
- **Browser Extension (Chromium MV3 Side Panel):** Fast text, video, and quick-add mining directly from the browser.
- **Local Backend (FastAPI + SQLite):** Handles dictionary lookups (`YomitanService` + `kiroku_dict.sqlite`), JLPT tagging, card storage, OCR, LLM enrichment, and optional AnkiConnect sync.
- **Optional Cloud Sync & PWA:** Cloudflare Worker / PWA support for cross-device study.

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
+-------------------+
```

---

## Key Features

- **Text, Video, and Quick-Add Mining:** Capture sentences, timestamps, audio, and screenshots from web pages and video players via the Chromium Side Panel.
- **Local Dictionary & JLPT Tagging:** Built-in `YomitanService` and `kiroku_dict.sqlite` with local JLPT level data—no external dictionary server required for core lookups.
- **Kanji Mastery & Study Workspace:** Dedicated desktop views for Kanji drills, SRS/study sessions, and progress tracking.
- **Grammar Reference & Audits:** Structured N5–N1 grammar reference and practice views.
- **Optional OCR & LLM Enrichment:** Extract text from manga/images via local OCR (`ocr_server/`) and generate nuance/context notes with local or cloud LLMs.
- **Optional AnkiConnect Sync:** Push mined cards directly to Anki Desktop when AnkiConnect (`2055492159`) is running.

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

## Privacy & Local-First Design

Your study database, mined cards, and API secrets stay on your machine by default. External network calls only occur when you explicitly configure cloud sync or a cloud LLM provider.

---

## Third-Party Notices

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and license details for bundled and pinned dependencies (including SudachiPy, Sudachi dictionaries, and pypdf).

---

## License

This project is licensed under the [MIT License](LICENSE).
