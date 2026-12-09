# CleanPage — Distraction & SEO-Free Browser Scraper

A lightweight, zero-dependency **Manifest V3** browser extension for **Google Chrome** and **Microsoft Edge** with a **Black & Dark Blue** UI that extracts clean human-readable page content while preserving original SEO metadata for AI workflows.

## Features
- **Chromium Manifest V3 (Chrome & Edge)**:
  - **URL Mode (Default)**: Fetches the canonical URL directly and parses with `DOMParser`, guaranteeing identical extracted words, word count, and reading time (`200 WPM`) across **Google Chrome** and **Microsoft Edge**.
  - **Live Mode (Auto-fallback for SPAs)**: Scrapes the active tab's live rendered DOM when a page is client-rendered or behind login.
- **Original SEO Preservation & AI Guard**:
  - Captures verbatim `<title>`, `<meta name="description">`, `<meta name="keywords">`, canonical URL, OpenGraph/Twitter tags, JSON-LD schemas, and `H1`–`H6` headings in `seo` without cluttering body text.
  - **AI Prompt Tab** with task presets (**Rewrite**, **Grammar**, **Expand**, **Summarize**) and **SEO Guard** to verify AI output preserves original SEO metadata and headings.
- **Strict MV3 Content Security Policy**: Zero inline scripts, zero inline event handlers, and no `unsafe-inline`.
- **Multi-Format Export**: View in **Reader**, **Markdown**, **Text**, **JSON**, or **AI Prompt**—and copy or download (`.md`, `.txt`, `.json`) in one click.

## Build Packages (Chrome & Edge)

```sh
node scripts/build-browsers.js
```

This generates separate installable unpacked folders and `.zip` packages from the shared source:
- `dist/chrome/` and `dist/cleanpage-chrome.zip`
- `dist/edge/` and `dist/cleanpage-edge.zip`

## Install & Run Locally

### Google Chrome
1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `dist/chrome` (or the root `clean-page-scraper` folder).

### Microsoft Edge
1. Open `edge://extensions`.
2. Enable **Developer mode** (left sidebar).
3. Click **Load unpacked** and select `dist/edge` (or the root `clean-page-scraper` folder).

## Run Tests
```sh
node --test tests/extractor.test.js
```
