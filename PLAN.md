# Backtest — fast desktop charting app (TradingView-style)

## Goal
A Windows desktop app that opens OHLC(V) **CSV files**, shows candlestick charts in
**several timeframes at once**, handles **100k–1M+ bars without lag**, and lets you
**draw** (trendlines, rays, horizontal/vertical lines, rectangles, Fibonacci).
No live data (v1).

## Stack
| Layer | Choice | Why |
|---|---|---|
| Desktop shell | **Tauri 2** (Rust) | Native window, small installer (~5–10 MB), low RAM vs Electron |
| Data engine | **Rust** (`app/src-tauri/src/core/`) | Parses multi-million-row CSVs in ~100 ms, resamples timeframes, caches results |
| Chart | **Lightweight Charts 5** (TradingView, open source) | Canvas renderer, draws only visible bars |
| Drawings | Custom TypeScript, Lightweight Charts *series primitives* | Separate layer, redraw only on change |
| UI | TypeScript + Vite, no framework | Nothing heavy between input and canvas |
| Windows build | GitHub Actions (`windows-latest`) → `.msi` / `.exe` | Builds installer on every push |

All app code lives in `app/`.

## Performance rules
1. Data travels from Rust to the UI as **raw binary** (`Float64Array` columns), never JSON.
2. Every timeframe is resampled **once** in Rust and cached; switching TF = cache hit.
3. The chart draws only visible bars, and Lightweight Charts only ever holds a sliding
   window of 20k bars; the window re-centres as you scroll (setData of 1M bars costs seconds).
4. Drawings are a primitive layer: they redraw only when the chart or a drawing changes.
5. Pointer moves are coalesced to one update per animation frame.
6. Heavy work never runs on the UI thread (Rust in Tauri; Web Worker in browser dev mode).

**Targets:** 1M M1 bars load < 2 s · timeframe switch < 200 ms · pan/zoom at 60 fps
· 100 drawings without frame drops.

## Architecture
```
app/
  package.json, vite.config.ts, tsconfig.json, index.html
  src/
    types.ts            shared contracts (bars, timeframes, backend, drawings)  ← FIXED API
    main.ts             bootstrap: backend → layout → toolbar → drawings
    styles.css
    data/
      binary.ts         decode the binary bar format
      backend.ts        DataBackend: TauriBackend (Rust) | BrowserBackend (Web Worker)
      csv.ts            TS CSV parser (browser mode + tests)
      resample.ts       TS resampler (browser mode + tests)
      worker.ts         Web Worker running csv+resample in browser mode
      sample.ts         synthetic data generator (dev/benchmark)
    chart/
      ChartPane.ts      one chart: candles + volume + legend, implements ChartPaneHandle
      Layout.ts         1 / 2 / 2-vertical / 4 pane grid, crosshair+time sync
    ui/
      Toolbar.ts        open CSV, dataset picker, per-pane timeframe, layout buttons
    drawings/
      DrawingStore.ts   per-symbol drawings, persistence (localStorage), change events
      DrawingLayer.ts   series primitive that renders all drawings of a pane
      interaction.ts    create / select / drag / delete with the pointer
      tools.ts          geometry + hit-testing per tool
      coords.ts         time↔x (handles times between bars / off-screen), price↔y
      DrawingToolbar.ts left vertical tool bar
  src-tauri/
    Cargo.toml, tauri.conf.json, capabilities/, icons/
    src/main.rs, lib.rs  Tauri commands
    core/                backtest-core crate (no Tauri dependency, tested on its own):
      csv.rs             format detection + parsing
      resample.rs        timeframe aggregation
      store.rs           dataset cache
.github/workflows/build.yml  Windows build + tests
```

### Binary bar format (Rust → TS)
Little-endian bytes: `u32 count`, `u32 reserved(0)`, then six `f64` columns of
`count` values: `time` (unix seconds, UTC), `open`, `high`, `low`, `close`, `volume`.
Total = `8 + 48·count` bytes. Columns start at offset 8, which keeps them 8-byte aligned.

### Tauri commands
- `load_csv(path: String) -> DatasetInfo`: parse, cache, return metadata
- `get_bars(dataset_id: String, tf: String) -> binary` (`tauri::ipc::Response`)
- `list_datasets() -> Vec<DatasetInfo>`
- `close_dataset(dataset_id: String)`

### CSV formats supported
- Header with named columns (case-insensitive, `<…>` stripped): date/time/datetime/timestamp,
  open/o, high/h, low/l, close/c, volume/vol/tickvol/real_volume
- MT4 history export (no header): `2024.01.02,00:00,o,h,l,c,v`
- MT5 export (tab, header `<DATE>\t<TIME>\t<OPEN>…<TICKVOL>\t<VOL>\t<SPREAD>`)
- Unix timestamps (s or ms), ISO-8601, `YYYY-MM-DD`, `YYYY.MM.DD`, `YYYY/MM/DD`, `YYYYMMDD`,
  `DD.MM.YYYY`, times `HH:MM[:SS]` / `HHMMSS`, separate or combined date+time
- Delimiter auto-detected (`,` `;` `\t`); unsorted rows are sorted, duplicate timestamps dropped
- Base timeframe detected as the most common gap between bars

### Timeframes
M1 M5 M15 M30 H1 H4 D1 W1 MN. Only TFs ≥ the file's base TF are offered.
Buckets aligned to UTC; W1 starts Monday 00:00; MN = calendar month.
Bar time is the bucket start; O=first, H=max, L=min, C=last, V=sum.

### Drawings
Tools: trendline, ray, extended line, horizontal line, vertical line, rectangle,
Fibonacci retracement. Anchors stored as **(time, price)**, so a drawing appears in every
pane/timeframe of the same symbol. Select by clicking, drag body or handles, `Delete` to remove,
`Esc` to cancel, `Shift` = horizontal/45° snap, magnet to OHLC while holding `Ctrl`.
Saved per symbol in `localStorage` (persists in the Tauri webview too).

### Second window (dual monitor)
`Ctrl+Shift+N` / toolbar button "New window" opens (or focuses) a second window, label `charts2`
(`index.html?window=charts2`, `app/src/charts.ts`): only charts (default 2 panes; right-click a pane for
Indicators / Settings / Layout 1 · 2 · 2v), no toolbars. The main window defaults to 2 panes too.
- **Data**: datasets stay in the Rust store, opened in the main window. Rust emits `datasets-changed` from
  `load_csv` / `close_dataset`; the charts window re-reads `list_datasets` and fills empty panes with M15 + H1.
- **Shared state** (drawings, chart settings, hide/lock/magnet, indicator hide-all, time zone): one localStorage;
  `app/src/sync.ts` turns `storage` events (plus a Tauri `kv` event as backup) into reloads. Handlers compare the
  stored text with what they hold, so an echo or duplicate event is a no-op and nothing is written back.
  The crosshair travels as Tauri events (BroadcastChannel in browser mode).
- **Indicators** are per pane id: `p1..p4` (main), `w2p1..` (charts window).
- **Disk**: both windows run `persist.ts`, but they send *patches* (`state_patch`: only the keys they changed) that
  Rust merges into `state.json` under a lock, so neither window can drop the other's keys. The charts window never
  overwrites localStorage from disk at startup.
- **Session**: `trad.session.charts2.v1` = open flag, layout, panes (file path, TF, view), window rect. Panes whose
  file is not open yet wait (and are kept in the session) until it appears. The window rect (physical px, normal
  size + maximized flag) is saved on move/resize; at reopen a rect whose centre is on no connected monitor falls back
  to the primary one; first open goes to the monitor the main window is not on. No window-state plugin is used.
- **Closing**: closing the main window asks the charts window to save, destroys it (it stays recorded as open and is
  reopened at the next start), flushes and quits. Closing the charts window records `open: false`.

## Execution (parallel agents)
| # | Agent | Owns |
|---|---|---|
| 0 | lead | plan, scaffold, `types.ts` contracts, integration, end-to-end testing, commits |
| 1 | Rust data engine | `app/src-tauri/**`, `.github/workflows/**` |
| 2 | Chart & UI | `app/src/data/**`, `app/src/chart/**`, `app/src/ui/**`, `main.ts`, `styles.css` |
| 3 | Drawings | `app/src/drawings/**` |

Then: integrate → Playwright end-to-end test in browser mode with a 1M-bar file → Rust tests →
Windows CI build → README.

## Later (v2 ideas)
Indicators (SMA/EMA/RSI), bar replay, more drawing tools (channel, text, measure),
symbol watchlist folder, dark/light theme, saved layouts.
