/** Drawing settings dialog (TradingView look): Style / Text / Coordinates / Visibility tabs with live preview. */
import type { ChartPaneHandle, Drawing, DrawingLine, GannLevel, DrawingPoint, DrawingText, ExtendMode, HAlign, LineDash, Timeframe, VAlign, VwapSource } from '../types';
import { TIMEFRAMES } from '../types';
import { getTimeZone } from '../timefmt';
import { checkbox, colorPicker, numberInput, openDialog, row, section, select, textArea, type DialogTab } from '../ui/dialog';
import { FIB_SLOTS } from './fib';
import { GANN_SLOTS } from './gann';
import { TOOL_NAMES, applyDefault, clone, isGlobalDrawing, resetTemplate, saveTemplate, setDrawingGlobal } from './model';
import type { Controller } from './shared';
import { fromZonedInput, toZonedInput } from './zoned';

const CSS = `
.dx-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:6px 24px; margin:8px 0 12px; }
.dx-lv { display:flex; align-items:center; gap:8px; }
.dx-lv .dlg-input { width:78px; }
.dx-lv.off .dlg-input { opacity:.45; }
.dx-lv .dlg-color { width:30px; height:30px; flex:none; }
.dx-tf { display:grid; grid-template-columns:repeat(3,1fr); gap:10px 12px; }
.dx-tog { min-width:32px; height:32px; padding:0 8px; border:1px solid #363a45; border-radius:6px; background:#131722; color:#d1d4dc; font:inherit; font-size:14px; cursor:pointer; }
.dx-tog:hover { border-color:#b2b5be; }
.dx-tog.on { background:#2962ff; border-color:#2962ff; color:#fff; }
.dx-time { width:210px !important; }
.dx-wide { width:100%; }
`;
let cssDone = false;

const EXTEND_OPTS: { value: ExtendMode; label: string }[] = [
  { value: 'none', label: "Don't extend" },
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
  { value: 'both', label: 'Both' },
];
const V_OPTS: { value: VAlign; label: string }[] = [
  { value: 'top', label: 'Top' },
  { value: 'middle', label: 'Middle' },
  { value: 'bottom', label: 'Bottom' },
];
const H_OPTS: { value: HAlign; label: string }[] = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];
const TEXT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40];
const FIB_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24];

/** Width + dash as two small selects (fits next to a color swatch in one row). */
function compactLine(width: number, dash: LineDash, onChange: (w: number, d: LineDash) => void): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'dlg-inline';
  const w = select<number>(width, [1, 2, 3, 4].map((v) => ({ value: v, label: `${v}px` })), (v) => {
    width = v;
    onChange(width, dash);
  });
  const d = select<LineDash>(
    dash,
    [
      { value: 'solid', label: '\u2500\u2500\u2500 Solid' },
      { value: 'dashed', label: '- - - Dashed' },
      { value: 'dotted', label: '\u00b7\u00b7\u00b7\u00b7 Dotted' },
    ],
    (v) => {
      dash = v;
      onChange(width, dash);
    },
  );
  w.style.minWidth = '0';
  w.style.width = '68px';
  d.style.minWidth = '0';
  d.style.width = '120px';
  wrap.append(w, d);
  return wrap;
}

export function openDrawingSettings(ctrl: Controller, pane: ChartPaneHandle, orig: Drawing, tab = 0): void {
  if (!cssDone) {
    cssDone = true;
    const st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  const draft: Drawing = clone(orig);
  const type = draft.type;
  const changed = (): void => ctrl.setDraft(draft);
  ctrl.setDraft(draft);

  const st = draft.style;
  const lineRow = (label: string, get: () => { color: string; width: number; dash: LineDash }, set: (c: string, w: number, d: LineDash) => void): HTMLElement => {
    let { color, width, dash } = get();
    return row(
      label,
      colorPicker(color, (c) => {
        color = c;
        set(color, width, dash);
        changed();
      }, { opacity: false }),
      compactLine(width, dash, (w, d) => {
        width = w;
        dash = d;
        set(color, width, dash);
        changed();
      }),
    );
  };
  const mainLine = (label: string): HTMLElement =>
    lineRow(label, () => st, (c, w, d) => {
      st.color = c;
      st.width = w;
      st.dash = d;
    });
  const check = (label: string, get: () => boolean, set: (v: boolean) => void): HTMLElement =>
    row(checkbox(get(), (v) => {
      set(v);
      changed();
    }, label));
  const sel = <T extends string | number>(value: T, opts: readonly (T | { value: T; label: string })[], set: (v: T) => void): HTMLSelectElement =>
    select(value, opts, (v) => {
      set(v);
      changed();
    });

  // ---- Style tabs -------------------------------------------------------------------------
  const styleTabs: DialogTab[] = [];
  switch (type) {
    case 'trendline':
    case 'ray':
    case 'extended':
      styleTabs.push({
        label: 'Style',
        render(el) {
          el.append(
            mainLine('Line'),
            row('Extend', sel<ExtendMode>(st.extend ?? 'none', EXTEND_OPTS, (v) => (st.extend = v))),
            check('Show price labels', () => !!st.showLabel, (v) => (st.showLabel = v)),
            check('Middle point', () => !!st.middlePoint, (v) => (st.middlePoint = v)),
          );
        },
      });
      break;
    case 'hline':
    case 'vline':
      styleTabs.push({
        label: 'Style',
        render(el) {
          el.append(
            mainLine('Line'),
            check(type === 'hline' ? 'Show price label' : 'Show time label', () => !!st.showLabel, (v) => (st.showLabel = v)),
          );
        },
      });
      break;
    case 'rect':
      styleTabs.push({
        label: 'Style',
        render(el) {
          const ml = st.middleLine as DrawingLine;
          el.append(
            row('Extend', sel<ExtendMode>(st.extend ?? 'none', EXTEND_OPTS, (v) => (st.extend = v))),
            mainLine('Border'),
            row(
              checkbox(ml.on, (v) => {
                ml.on = v;
                changed();
              }, 'Middle line'),
              colorPicker(ml.color, (c) => {
                ml.color = c;
                changed();
              }, { opacity: false }),
              compactLine(ml.width, ml.dash, (w, d) => {
                ml.width = w;
                ml.dash = d;
                changed();
              }),
            ),
            row(
              checkbox(st.fillOn !== false, (v) => {
                st.fillOn = v;
                changed();
              }, 'Background'),
              colorPicker(st.fill ?? 'rgba(41,98,255,0.15)', (c) => {
                st.fill = c;
                changed();
              }),
            ),
          );
        },
      });
      break;
    case 'fib':
      styleTabs.push({ label: 'Style', render: (el) => renderFib(el, draft, changed) });
      break;
    case 'gannbox':
      styleTabs.push({ label: 'Style', render: (el) => renderGann(el, draft, changed) });
      break;
    case 'long':
    case 'short':
      styleTabs.push(
        {
          label: 'Inputs',
          render(el) {
            const p = draft.position!;
            el.append(
              row('Account size', numberInput(p.accountSize, (v) => ((p.accountSize = v), changed()), { min: 0 })),
              row(
                'Risk',
                numberInput(p.risk, (v) => ((p.risk = v), changed()), { min: 0 }),
                sel<'percent' | 'amount'>(p.riskUnit, [{ value: 'percent', label: '%' }, { value: 'amount', label: 'Amount' }], (v) => (p.riskUnit = v)),
              ),
              row('Lot size', numberInput(p.lotSize, (v) => ((p.lotSize = v > 0 ? v : 1), changed()), { min: 0 })),
              row('Qty precision', numberInput(p.qtyPrecision, (v) => ((p.qtyPrecision = Math.max(0, Math.min(8, Math.round(v)))), changed()), { min: 0, max: 8, step: 1 })),
              check('Show stats', () => st.showStats !== false, (v) => (st.showStats = v)),
            );
          },
        },
        {
          label: 'Style',
          render(el) {
            const col = (label: string, get: () => string, set: (c: string) => void): HTMLElement =>
              row(label, colorPicker(get(), (c) => {
                set(c);
                changed();
              }, { opacity: false }));
            el.append(
              col('Profit color', () => st.profitColor!, (c) => (st.profitColor = c)),
              col('Stop color', () => st.stopColor!, (c) => (st.stopColor = c)),
              mainLine('Entry line'),
              col('Label text', () => st.textColor!, (c) => (st.textColor = c)),
            );
          },
        },
      );
      break;
    case 'brush':
      styleTabs.push({
        label: 'Style',
        render(el) {
          el.append(
            row('Color', colorPicker(st.color, (c) => {
              st.color = c;
              changed();
            }, { opacity: false })),
            row('Width', numberInput(st.width, (v) => ((st.width = Math.min(10, Math.max(1, Math.round(v)))), changed()), { min: 1, max: 10, step: 1 })),
            row('Opacity %', numberInput(Math.round((st.opacity ?? 1) * 100), (v) => ((st.opacity = Math.min(100, Math.max(5, v)) / 100), changed()), { min: 5, max: 100, step: 5 })),
          );
        },
      });
      break;
    case 'avwap':
      styleTabs.push(
        {
          label: 'Inputs',
          render(el) {
            const v = st.vwap!;
            el.append(
              row('Source', sel<VwapSource>(v.source, [{ value: 'hlc3', label: 'HLC3' }, { value: 'close', label: 'Close' }, { value: 'ohlc4', label: 'OHLC4' }], (x) => (v.source = x))),
              check('Bands (std dev)', () => v.bands, (x) => (v.bands = x)),
              ...[0, 1, 2].map((i) => row(`Band ${i + 1} multiplier`, numberInput(v.mults[i], (x) => ((v.mults[i] = Math.max(0, x)), changed()), { min: 0, step: 0.1 }))),
            );
          },
        },
        { label: 'Style', render: (el) => el.append(mainLine('Line')) },
      );
      break;
  }

  // ---- Text tab -----------------------------------------------------------------------------
  const hasText = !!st.text && type !== 'fib' && type !== 'gannbox';
  const textTab: DialogTab = {
    label: 'Text',
    render(el) {
      const t = st.text as DrawingText;
      const tog = (label: string, title: string, get: () => boolean, set: (v: boolean) => void, css: string): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'dx-tog' + (get() ? ' on' : '');
        b.textContent = label;
        b.title = title;
        b.style.cssText = css;
        b.addEventListener('click', () => {
          set(!get());
          b.classList.toggle('on', get());
          changed();
        });
        return b;
      };
      const ta = textArea(t.text, (v) => {
        t.text = v;
        changed();
      });
      ta.classList.add('dx-wide');
      el.append(
        row(
          '',
          colorPicker(t.color, (c) => {
            t.color = c;
            changed();
          }, { opacity: false }),
          sel<number>(t.size, TEXT_SIZES, (v) => (t.size = v)),
          tog('B', 'Bold', () => t.bold, (v) => (t.bold = v), 'font-weight:700'),
          tog('I', 'Italic', () => t.italic, (v) => (t.italic = v), 'font-style:italic'),
        ),
        ta,
        row('Text alignment', sel<VAlign>(t.v, V_OPTS, (v) => (t.v = v)), sel<HAlign>(t.h, H_OPTS, (v) => (t.h = v))),
      );
    },
  };

  // ---- Coordinates tab ----------------------------------------------------------------------
  const coordTab: DialogTab = {
    label: 'Coordinates',
    render(el) {
      const names: Record<string, string[]> = {
        long: ['Entry', 'Target', 'Stop'],
        short: ['Entry', 'Target', 'Stop'],
        avwap: ['Anchor'],
      };
      const labels = names[type] ?? draft.points.map((_, i) => `Point ${i + 1}`);
      const pf = pane.series.options().priceFormat as { minMove?: number };
      const step = pf.minMove && pf.minMove > 0 ? pf.minMove : undefined;
      const pos = type === 'long' || type === 'short';
      draft.points.forEach((p: DrawingPoint, i) => {
        el.append(section(labels[i] ?? `Point ${i + 1}`));
        if (type !== 'vline' && type !== 'avwap') {
          el.append(row('Price', numberInput(p.price, (v) => ((p.price = v), changed()), { step })));
        }
        if (type !== 'hline') {
          const inp = document.createElement('input');
          inp.type = 'datetime-local';
          inp.step = '60';
          inp.className = 'dlg-input dx-time';
          inp.value = toZonedInput(p.time, getTimeZone());
          inp.addEventListener('input', () => {
            const t = fromZonedInput(inp.value, getTimeZone());
            if (!Number.isFinite(t)) return;
            p.time = t;
            if (pos && i > 0) {
              draft.points[1].time = t;
              draft.points[2].time = t;
            }
            changed();
          });
          el.append(row(`Time (${getTimeZone()})`, inp));
        }
      });
    },
  };

  // ---- Visibility tab --------------------------------------------------------------------------
  const visTab: DialogTab = {
    label: 'Visibility',
    render(el) {
      const grid = document.createElement('div');
      grid.className = 'dx-tf';
      for (const tf of TIMEFRAMES) {
        grid.append(
          checkbox(!(draft.hiddenTfs ?? []).includes(tf), (v) => {
            const set = new Set<Timeframe>(draft.hiddenTfs ?? []);
            if (v) set.delete(tf);
            else set.add(tf);
            if (set.size) draft.hiddenTfs = TIMEFRAMES.filter((x) => set.has(x));
            else delete draft.hiddenTfs;
            changed();
          }, tf),
        );
      }
      el.append(
        section('Charts'),
        row(checkbox(isGlobalDrawing(draft), (v) => {
          setDrawingGlobal(draft, v, pane.id);
          changed();
        }, 'Show in all charts')),
        section('Show on timeframes'),
        grid,
      );
    },
  };

  /** Re-apply default style in place (the tab closures hold a reference to draft.style). */
  const resetDraft = (factory: boolean): void => {
    const old = draft.style;
    applyDefault(draft, factory);
    const fresh = draft.style;
    for (const k of Object.keys(old)) delete (old as unknown as Record<string, unknown>)[k];
    Object.assign(old, fresh);
    draft.style = old;
    changed();
  };

  const tabs: DialogTab[] = [...styleTabs];
  if (hasText) tabs.push(textTab);
  if (type === 'brush') tabs.push(visTab);
  else tabs.push(coordTab, visTab);

  openDialog({
    title: TOOL_NAMES[type],
    tabs,
    tab: Math.min(tab, tabs.length - 1),
    width: type === 'fib' ? 520 : type === 'gannbox' ? 460 : undefined,
    templates: [
      {
        label: 'Save as default',
        action: () => saveTemplate(draft),
      },
      {
        label: 'Apply default',
        action: () => resetDraft(false),
      },
      {
        label: 'Reset to factory',
        action: () => {
          resetTemplate(type);
          resetDraft(true);
        },
      },
    ],
    onOk() {
      orig.points = draft.points;
      orig.style = draft.style;
      if (draft.position) orig.position = draft.position;
      if (draft.hiddenTfs) orig.hiddenTfs = draft.hiddenTfs;
      else delete orig.hiddenTfs;
      if (draft.owner) orig.owner = draft.owner;
      if (draft.allCharts) orig.allCharts = true;
      else delete orig.allCharts;
      ctrl.setDraft(null);
      ctrl.store.changed(orig.symbol);
      ctrl.store.flush();
      ctrl.selection.emit();
    },
    onCancel() {
      ctrl.setDraft(null);
    },
  });
}

// ---- Fib style tab -----------------------------------------------------------------------------

function renderFib(el: HTMLElement, d: Drawing, changed: () => void): void {
  const st = d.style;
  const f = st.fib!;
  el.append(
    row(
      checkbox(f.trendOn, (v) => {
        f.trendOn = v;
        changed();
      }, 'Trend line'),
      colorPicker(st.color, (c) => {
        st.color = c;
        changed();
      }, { opacity: false }),
      compactLine(st.width, st.dash, (w, ds) => {
        st.width = w;
        st.dash = ds;
        changed();
      }),
    ),
    row(
      'Levels line',
      compactLine(f.lineWidth, f.lineDash, (w, ds) => {
        f.lineWidth = w;
        f.lineDash = ds;
        changed();
      }),
    ),
    row('Extend', select<ExtendMode>(st.extend ?? 'none', EXTEND_OPTS, (v) => ((st.extend = v), changed()))),
  );
  const grid = document.createElement('div');
  grid.className = 'dx-grid2';
  const half = FIB_SLOTS / 2;
  const cells: HTMLElement[] = new Array(FIB_SLOTS);
  for (let i = 0; i < FIB_SLOTS; i++) {
    const lv = f.levels[i];
    const cell = document.createElement('div');
    cell.className = 'dx-lv' + (lv.on ? '' : ' off');
    cell.append(
      checkbox(lv.on, (v) => {
        lv.on = v;
        cell.classList.toggle('off', !v);
        changed();
      }),
      numberInput(lv.value, (v) => {
        lv.value = v;
        changed();
      }, { step: 0.001 }),
      colorPicker(lv.color, (c) => {
        lv.color = c;
        changed();
      }, { opacity: false }),
    );
    // column-major: slots 0..11 left, 12..23 right (as in TradingView)
    const r = i % half;
    const c = Math.floor(i / half);
    cell.style.gridRow = String(r + 1);
    cell.style.gridColumn = String(c + 1);
    cells[i] = cell;
  }
  grid.append(...cells);
  el.append(grid);

  el.append(
    row(
      checkbox(f.oneColor, (v) => {
        f.oneColor = v;
        changed();
      }, 'Use one color'),
      colorPicker(f.color, (c) => {
        f.color = c;
        f.oneColor = true;
        changed();
      }, { opacity: false }),
    ),
  );
  const rng = document.createElement('input');
  rng.type = 'range';
  rng.min = '0';
  rng.max = '100';
  rng.className = 'dlg-range';
  rng.value = String(Math.round(f.bgOpacity * 100));
  rng.addEventListener('input', () => {
    f.bgOpacity = Number(rng.value) / 100;
    changed();
  });
  el.append(
    row(
      checkbox(f.background, (v) => {
        f.background = v;
        changed();
      }, 'Background'),
      rng,
    ),
    row(checkbox(f.reverse, (v) => ((f.reverse = v), changed()), 'Reverse')),
    row(checkbox(f.prices, (v) => ((f.prices = v), changed()), 'Prices')),
    row(
      checkbox(f.showLevels, (v) => ((f.showLevels = v), changed()), 'Levels'),
      select<'values' | 'percents'>(f.levelsMode, [{ value: 'values', label: 'Values' }, { value: 'percents', label: 'Percents' }], (v) => ((f.levelsMode = v), changed())),
    ),
    row(
      'Labels',
      select<HAlign>(f.labelH, H_OPTS, (v) => ((f.labelH = v), changed())),
      select<VAlign>(f.labelV, V_OPTS, (v) => ((f.labelV = v), changed())),
    ),
    row('Font size', select<number>(f.fontSize, FIB_SIZES.includes(f.fontSize) ? FIB_SIZES : [...FIB_SIZES, f.fontSize].sort((a, b) => a - b), (v) => ((f.fontSize = v), changed()))),
    row(checkbox(f.log, (v) => ((f.log = v), changed()), 'Fib levels based on log scale')),
  );
}

// ---- Gann box style tab -------------------------------------------------------------------------

function opacitySlider(value: number, onChange: (v: number) => void): HTMLInputElement {
  const rng = document.createElement('input');
  rng.type = 'range';
  rng.min = '0';
  rng.max = '100';
  rng.className = 'dlg-range';
  rng.value = String(Math.round(value * 100));
  rng.addEventListener('input', () => onChange(Number(rng.value) / 100));
  return rng;
}

function renderGann(el: HTMLElement, d: Drawing, changed: () => void): void {
  const g = d.style.gann!;
  const levelGrid = (levels: GannLevel[]): HTMLElement => {
    const grid = document.createElement('div');
    grid.className = 'dx-grid2';
    for (let i = 0; i < GANN_SLOTS; i++) {
      const lv = levels[i];
      const cell = document.createElement('div');
      cell.className = 'dx-lv' + (lv.on ? '' : ' off');
      cell.append(
        checkbox(lv.on, (v) => {
          lv.on = v;
          cell.classList.toggle('off', !v);
          changed();
        }),
        numberInput(lv.value, (v) => {
          lv.value = v;
          changed();
        }, { step: 0.001 }),
        colorPicker(lv.color, (c) => {
          lv.color = c;
          changed();
        }, { opacity: false }),
      );
      grid.append(cell);
    }
    return grid;
  };
  const flag = (label: string, get: () => boolean, set: (v: boolean) => void): HTMLElement =>
    row(checkbox(get(), (v) => {
      set(v);
      changed();
    }, label));
  const bg = (label: string, get: () => boolean, set: (v: boolean) => void, op: number, setOp: (v: number) => void): HTMLElement =>
    row(
      checkbox(get(), (v) => {
        set(v);
        changed();
      }, label),
      opacitySlider(op, (v) => {
        setOp(v);
        changed();
      }),
    );
  el.append(
    section('Price levels'),
    levelGrid(g.priceLevels),
    flag('Left labels', () => g.priceLeft, (v) => (g.priceLeft = v)),
    flag('Right labels', () => g.priceRight, (v) => (g.priceRight = v)),
    bg('Background', () => g.priceBg, (v) => (g.priceBg = v), g.priceBgOpacity, (v) => (g.priceBgOpacity = v)),
    section('Time levels'),
    levelGrid(g.timeLevels),
    flag('Top labels', () => g.timeTop, (v) => (g.timeTop = v)),
    flag('Bottom labels', () => g.timeBottom, (v) => (g.timeBottom = v)),
    bg('Background', () => g.timeBg, (v) => (g.timeBg = v), g.timeBgOpacity, (v) => (g.timeBgOpacity = v)),
    section('Options'),
    row(
      checkbox(g.angles, (v) => {
        g.angles = v;
        changed();
      }, 'Angles'),
      colorPicker(d.style.color, (c) => {
        d.style.color = c;
        changed();
      }, { opacity: false }),
      compactLine(d.style.width, d.style.dash, (w, ds) => {
        d.style.width = w;
        d.style.dash = ds;
        changed();
      }),
    ),
    flag('Reverse', () => g.reverse, (v) => (g.reverse = v)),
    row(
      checkbox(g.oneColor, (v) => {
        g.oneColor = v;
        changed();
      }, 'Use one color'),
      colorPicker(g.color, (c) => {
        g.color = c;
        g.oneColor = true;
        changed();
      }, { opacity: false }),
    ),
    row(
      'Levels line',
      compactLine(g.lineWidth, g.lineDash, (w, ds) => {
        g.lineWidth = w;
        g.lineDash = ds;
        changed();
      }),
    ),
  );
}
