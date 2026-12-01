# Vade — Offline-First Clinical Reader & Active Recall Companion

Vade is a **100% offline-first** clinical textbook PDF reader, annotation workbench, full-text search engine, and FSRS spaced-repetition companion built with React, TypeScript, Tailwind CSS, PDF.js, and Capacitor for Android.

Zero cloud LLMs, zero API keys, and zero external accounts are required. Every study intelligence capability—medical BM25F / native SQLite FTS5 search, deterministic clinical fact extraction, Concept Dossiers, Smart Cloze flashcard generation, and FSRS v4 scheduling—runs locally on-device.

## Key Capabilities

- **PDF Reader & Clinical Study Surfaces**: Fast PDF.js rendering with adjacent page pre-rendering, Single Page / 2-Page Spread / Vertical Scroll / Distraction-Free Reflow modes, pen & highlight ink embedding into PDFs, Table of Contents drawer, in-document search, and diagram image lightbox.
- **Hybrid Offline Search & Concept Intelligence**:
  - **Web / PWA**: IndexedDB inverted index (`BM25F` with medical synonym expansion, typo recovery, and clinical dose/threshold/red-flag boosting).
  - **Android (Capacitor)**: Native SQLite WAL + `FTS5` (with automatic `FTS4` fallback) via `NativeSearchPlugin` & `VadeSearchDatabaseHelper` for millisecond searches across 30,000+ textbook pages, plus Android Foreground Indexing Service support.
  - **Concept Dossiers**: Cross-textbook deterministic dosing, threshold, red-flag, and protocol aggregation with page jumps.
- **Active Recall & Spaced Repetition**: FSRS v4 scheduling, Smart Cloze suggestions, Image Occlusion cards from PDF snips, and Markdown/JSON export.
- **Offline Storage, Backups & Android SAF**: Storage Access Framework (`SafPdfPlugin`) zero-copy PDF linking, batch folder relinking, streaming/chunked backup & portable `.vade-index.gz` archive export/restore, and local storage health diagnostics.
- **Adaptive Ergonomics**: Daylight, Warm Paper, OLED Night, E-Ink Light, and E-Ink Dark themes; adjustable UI text scale; left/right-handed reader ergonomics; and Rotation Focus exam countdown.

## Architecture Overview

- `src/App.tsx` — Top-level workspace shell composing focused domain hooks:
  - `src/hooks/useStudyWorkspace.ts` — Workspace state, IndexedDB/localStorage hydration & persistence, display/ergonomics preferences, rotation focus, and study entity CRUD.
  - `src/hooks/useIndexingController.ts` — Offline full-text indexing pipeline, signature-guarded search engine backfill, legacy index upgrades, and Android foreground service coordination.
  - `src/hooks/useRelinkAndRestore.ts` — PDF import, single/batch/folder SAF relinking, backup/index archive restore, and app-private imported PDF cleanup.
- `src/components/PdfReaderView.tsx` — PDF reader surface paired with:
  - `src/hooks/usePdfDocumentLifecycle.ts` — PDF.js open/destroy lifecycle, pre-render cache & `page.cleanup()`, text layer binding, passive page indexing, and in-doc search scanning.
  - `src/components/reader/ReaderOverlays.tsx` — TOC drawer, in-doc search bar, Save/Embed sheet, Section Complete sheet, Flashcard/Snip/Image Occlusion modal, and overflow settings menu.
- `android/app/src/main/java/com/vade/clinicalreader/` — Native Capacitor plugins (`SafPdfPlugin`, `NativeSearchPlugin`, `VadeSearchDatabaseHelper`, `VadeIndexingService`, `MainActivity`).

## Development & Testing

```bash
# Install dependencies
npm install

# Run local dev server (Express + Vite on http://localhost:3000)
npm run dev

# Run TypeScript unit tests (node:test via tsx)
npm test

# Type-check with TypeScript
npm run lint

# Build production web bundle
npm run build
```

### Android Build & Native Unit Tests

See `ANDROID_BUILD.md` for full Capacitor + Android Studio packaging instructions.

```bash
# Build web assets and sync into android/
npm run android:sync

# Run JVM / Robolectric unit tests for VadeSearchDatabaseHelper & SafPdfPlugin
cd android && ./gradlew testDebugUnitTest
```
