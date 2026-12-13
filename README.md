# Backtest

Backtest is a fast desktop charting app for Windows, in the style of TradingView. It opens OHLC CSV files, shows several timeframes side by side, stays smooth with 1M+ bars, and has drawing tools.

Built with **Tauri 2** (Rust) + **TypeScript** + **Lightweight Charts 5**. See [PLAN.md](PLAN.md) for the design.

## Download
- **Releases:** the latest tagged version has the Windows installers (`.msi` and setup `.exe`) and `SHA256SUMS.txt`.
- **Actions:** every push builds the installer: *Actions -> "build" -> a run -> Artifacts -> `Backtest-windows`*.

## Check that an installer is genuine
1. **Exact commit:** each Actions run and each Release shows the commit it was built from. Read the source at that commit if you like.
2. **Build attestation:** with the [GitHub CLI](https://cli.github.com) run
   `gh attestation verify <file> --repo <owner>/Backtest`. It proves the file was built by this repo's GitHub Actions workflow.
3. **SHA256:** on Windows run `certutil -hashfile <file> SHA256` and compare the result with `SHA256SUMS.txt`.
4. **SmartScreen:** Windows may warn "unknown publisher" because the app is not code-signed (that costs money). Steps 1 to 3 are how you can still trust the file. Click *More info -> Run anyway*.

## Build it yourself (Windows)
Install [Node 22](https://nodejs.org), [Rust](https://rustup.rs), and the *Visual Studio C++ Build Tools* (WebView2 is already part of Windows 10 and 11). Then:
```bash
cd app
npm ci
npm run tauri build
```
The installers appear in `app/src-tauri/target/release/bundle/msi/` and `.../nsis/`.

## Features
- **CSV import:** MT4 and MT5 history exports, generic CSVs with headers, unix timestamps, `,` `;` or tab separated. The format is detected automatically. Open with **Ctrl+O**, the *Open CSV* button, or drag files onto the window.
- **Timeframes:** M1 M5 M15 M30 H1 H4 D1 W1 MN, built from your data by the Rust engine and cached.
- **Layouts:** 1, 2 side-by-side, 2 stacked or 4 panes. Each pane has its own symbol and timeframe, and the crosshair is synced between panes of the same symbol.
- **Drawings:** trendline, ray, extended line, horizontal and vertical lines, rectangle, Fibonacci retracement, long and short position, and anchored VWAP.
  - **Settings dialog:** double-click a drawing (or use the gear) for Style, Text, Coordinates and Visibility tabs.
  - **Fibonacci:** 24 editable levels.
  - **Text:** works on lines and boxes.
  - **Templates:** *Template → Save as default* makes new drawings of that tool use your style.
  - **Magnet:** off, weak or strong. Hold Ctrl to toggle it while drawing.
  - **Lock and hide:** lock all drawings, or hide drawings, indicators or everything.
  - **Saving:** drawings are saved per symbol and show on every timeframe.
  - **Shortcuts:**

    | Tool | Key | Tool | Key |
    |---|---|---|---|
    | Trendline | Alt+T | Rectangle | Alt+B |
    | Ray | Alt+R | Fibonacci | Alt+F |
    | Extended line | Alt+E | Long position | Alt+L |
    | Horizontal line | Alt+H | Short position | Alt+S |
    | Vertical line | Alt+V | Anchored VWAP | Alt+W |

    Press **Delete** to remove the selected drawing and **Esc** to return to the cursor.
- **Indicators** (*ƒx Indicators* button):
  - **Moving averages:** SMA, EMA, WMA, VWMA.
  - **Bands and channels:** Bollinger Bands, Keltner, Donchian.
  - **Oscillators:** RSI, MACD, Stochastic, ADX/DMI, ATR.
  - **Volume:** VWAP, OBV.
  - **Other:** PD arrays with last-push Fibonacci, and session boxes.
  - Each indicator has its own settings, its own style, and values shown in the legend.
- **Chart settings** (gear on the top right, or right-click the chart):
  - Bar type: candles, hollow candles, bars, line, area or Heikin Ashi.
  - Body, border and wick colors.
  - Background: solid or gradient.
  - Grid lines and crosshair style.
  - Price scale mode: normal, log, percent or indexed.
  - Time zone.
- **Second window for a second monitor** (`Ctrl+Shift+N` or the "New window" button): a charts-only window with two
  charts (right-click a chart for Indicators, Settings and the 1 / 2 / 2-stacked layout). Files are opened in the main
  window and show up in the dropdowns of both; drawings, chart settings and indicator visibility stay in sync live,
  and the window's position, size, monitor and charts are restored at the next start.

## Performance (measured)
| | |
|---|---|
| Parse a 1M-row M1 CSV (Rust) | ~0.2 s |
| Build all 9 timeframes from 1M bars (Rust) | ~0.06 s, cached afterwards |
| Show 1M bars (sliding 20k-bar window) | ~0.1 s |
| Pan / zoom | 60 fps; ~0.12 s hitch when the window slides (only when panning far while fully zoomed out) |
| 200 drawings while panning | 60 fps |

## Develop
Requirements: [Node 22](https://nodejs.org), [Rust](https://rustup.rs). On Windows, also install the *Microsoft C++ Build Tools*; WebView2 is already included in Windows 10 and 11.

```bash
cd app
npm install
npm run tauri dev      # desktop app with hot reload
npm run tauri build    # installer in app/src-tauri/target/release/bundle/
```

To run the UI in a browser without Rust (parsing happens in a Web Worker): `npm run dev`, then open http://localhost:1420. Add `?sample=1000000` to the URL to load 1M synthetic bars.

Tests:
```bash
cd app && npm test && npm run typecheck
cd app/src-tauri/core && cargo test --release
```

## License
MIT (see [LICENSE](LICENSE)). Third-party components and their licenses: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Charts by [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/).
