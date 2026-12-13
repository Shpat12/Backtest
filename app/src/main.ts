// Entry point. Persisted state (Tauri: <app data>/state.json) must be in localStorage before any module
// reads it at import time (chart settings, time zone, ...), so the app itself is imported afterwards.
// Two windows share this bundle: the main window (app.ts) and the second charts window (?window=charts2, charts.ts).
import { initPersistence } from './persist';
import { IS_CHARTS_WINDOW } from './winctx';

await initPersistence();
if (IS_CHARTS_WINDOW) await import('./charts');
else await import('./app');
