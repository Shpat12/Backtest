import { COMMON_TIMEZONES, getTimeZone, setTimeZone } from '../timefmt';
import { DEFAULT_SETTINGS, getSettings, saveSettings, setSettings } from '../chart/settings';
import type { BarType, ChartSettings, GridStyle } from '../chart/settings';
import { checkbox, colorPicker, numberInput, openDialog, row, section, select, textInput } from './dialog';
import { MOD_OPTIONS } from '../modifiers';
import { isTauri } from '../persist';
import type { DialogHandle } from './dialog';

const BAR_TYPES: { value: BarType; label: string }[] = [
  { value: 'candles', label: 'Candles' },
  { value: 'hollow', label: 'Hollow candles' },
  { value: 'bars', label: 'Bars (OHLC)' },
  { value: 'line', label: 'Line' },
  { value: 'area', label: 'Area' },
  { value: 'heikin', label: 'Heikin Ashi' },
];
const STYLES: { value: GridStyle; label: string }[] = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
];

function timeZoneOptions(): { value: string; label: string }[] {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const opts = [{ value: 'UTC', label: 'UTC' }];
  if (local && local !== 'UTC') opts.push({ value: local, label: `Local (${local})` });
  for (const z of COMMON_TIMEZONES) if (z !== 'UTC' && z !== local) opts.push({ value: z, label: z.replace(/_/g, ' ') });
  const cur = getTimeZone();
  if (!opts.some((o) => o.value === cur)) opts.push({ value: cur, label: cur });
  return opts;
}

let open: DialogHandle | null = null;

/** TradingView-style "Chart settings" dialog. Live preview on every pane; Cancel reverts; Ok saves. */
export function openChartSettings(tab = 0): DialogHandle {
  open?.close();
  const snapshot = getSettings();
  const tzSnapshot = getTimeZone();
  const set = (p: Partial<ChartSettings>) => void setSettings(p);
  const cur = () => getSettings();
  const colorRow = (label: string, on: keyof ChartSettings, up: keyof ChartSettings, down: keyof ChartSettings) =>
    row(
      label,
      checkbox(cur()[on] as boolean, (v) => set({ [on]: v })),
      colorPicker(cur()[up] as string, (v) => set({ [up]: v })),
      colorPicker(cur()[down] as string, (v) => set({ [down]: v })),
    );
  const colorOnly = (label: string, key: keyof ChartSettings) => row(label, colorPicker(cur()[key] as string, (v) => set({ [key]: v })));
  const toggle = (label: string, key: keyof ChartSettings) => row('', checkbox(cur()[key] as boolean, (v) => set({ [key]: v }), label));
  const gridRow = (label: string, on: keyof ChartSettings, color: keyof ChartSettings, style: keyof ChartSettings) =>
    row(
      label,
      checkbox(cur()[on] as boolean, (v) => set({ [on]: v })),
      colorPicker(cur()[color] as string, (v) => set({ [color]: v })),
      select(cur()[style] as GridStyle, STYLES, (v) => set({ [style]: v })),
    );

  /** Modifier picker: a fixed choice or "Letter key" with a one-character box. */
  const modRow = (label: string, key: 'syncKey' | 'drawAllKey' | 'screenshotKey') => {
    const v = cur()[key];
    const isKey = v.startsWith('key:');
    const box = textInput(isKey ? v.slice(4) : '', (t) => {
      const c = t.trim().toLowerCase().slice(-1);
      if (/^[a-z0-9]$/.test(c)) set({ [key]: `key:${c}` });
    });
    box.maxLength = 1;
    box.style.width = '40px';
    box.style.display = isKey ? '' : 'none';
    const sel = select<string>(isKey ? 'key' : v, [...MOD_OPTIONS, { value: 'key', label: 'Letter key…' }], (o) => {
      if (o === 'key') {
        box.style.display = '';
        box.focus();
      } else {
        box.style.display = 'none';
        set({ [key]: o });
      }
    });
    return row(label, sel, box);
  };

  const screenshotFolderRow = () => {
    const box = textInput(cur().screenshotFolder, (t) => set({ screenshotFolder: t.trim() }), 'Default: Pictures\\Backtest');
    const browse = document.createElement('button');
    browse.className = 'dlg-btn';
    browse.textContent = 'Browse…';
    browse.addEventListener('click', () => {
      void (async () => {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const dir = await open({ directory: true, defaultPath: box.value.trim() || undefined });
        if (typeof dir === 'string') {
          box.value = dir;
          set({ screenshotFolder: dir });
        }
      })();
    });
    return row('Save to folder', box, browse);
  };

  const dlg = openDialog({
    title: 'Chart settings',
    width: 500,
    tab,
    tabs: [
      {
        label: 'Symbol',
        render: (el) => {
          el.append(
            section('Candles'),
            row('Bar type', select(cur().barType, BAR_TYPES, (v) => { set({ barType: v }); dlg.refresh(); })),
          );
          if (cur().barType === 'line' || cur().barType === 'area') el.append(colorOnly('Line color', 'lineColor'));
          el.append(
            colorRow('Body', 'bodyOn', 'bodyUp', 'bodyDown'),
            colorRow('Borders', 'borderOn', 'borderUp', 'borderDown'),
            colorRow('Wick', 'wickOn', 'wickUp', 'wickDown'),
            toggle('Color bars based on previous close', 'colorByPrevClose'),
            section('Data modification'),
            row(
              'Precision',
              select<string>(String(cur().precision), [{ value: 'auto', label: 'Default' }, ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((d) => ({ value: String(d), label: `${d} decimals` }))], (v) =>
                set({ precision: v === 'auto' ? 'auto' : Number(v) }),
              ),
            ),
            section('Time zone'),
            row('Time zone', select(getTimeZone(), timeZoneOptions(), (v) => setTimeZone(v))),
          );
        },
      },
      {
        label: 'Status line',
        render: (el) =>
          el.append(
            section('Status line'),
            toggle('Symbol and timeframe', 'showTitle'),
            toggle('OHLC values', 'showOHLC'),
            toggle('Bar change values', 'showChange'),
            toggle('Volume', 'showVolume'),
          ),
      },
      {
        label: 'Scales',
        render: (el) =>
          el.append(
            section('Price scale'),
            row('Scale mode', select(cur().scaleMode, [
              { value: 'normal', label: 'Normal' },
              { value: 'log', label: 'Logarithmic' },
              { value: 'percent', label: 'Percent' },
              { value: 'indexed', label: 'Indexed to 100' },
            ], (v) => set({ scaleMode: v }))),
            toggle('Auto (fits data to screen)', 'autoScale'),
            row('Scale placement', select(cur().scalePlacement, [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }], (v) => set({ scalePlacement: v }))),
            section('Labels'),
            toggle('Last price label', 'lastPriceLabel'),
            toggle('Last price line', 'lastPriceLine'),
          ),
      },
      {
        label: 'Appearance',
        render: (el) => {
          const bg = cur();
          el.append(
            section('Background'),
            row(
              'Background',
              select(bg.bgType, [{ value: 'solid', label: 'Solid' }, { value: 'gradient', label: 'Gradient' }], (v) => { set({ bgType: v }); dlg.refresh(); }),
              colorPicker(bg.bgColor, (v) => set({ bgColor: v }), { opacity: false }),
              ...(bg.bgType === 'gradient' ? [colorPicker(bg.bgColor2, (v) => set({ bgColor2: v }), { opacity: false })] : []),
            ),
            section('Grid'),
            gridRow('Vert grid lines', 'vGridOn', 'vGridColor', 'vGridStyle'),
            gridRow('Horz grid lines', 'hGridOn', 'hGridColor', 'hGridStyle'),
            section('Crosshair'),
            row(
              'Crosshair',
              colorPicker(bg.crosshairColor, (v) => set({ crosshairColor: v })),
              select(bg.crosshairStyle, STYLES, (v) => set({ crosshairStyle: v })),
              select(bg.crosshairMode, [{ value: 'normal', label: 'Normal' }, { value: 'magnet', label: 'Magnet' }], (v) => set({ crosshairMode: v })),
            ),
            section('Scales'),
            row('Text', colorPicker(bg.textColor, (v) => set({ textColor: v })), numberInput(bg.fontSize, (v) => set({ fontSize: v }), { min: 8, max: 24, step: 1, width: 60 })),
            colorOnly('Lines', 'scaleLineColor'),
            row('Margin right', numberInput(bg.rightMargin, (v) => set({ rightMargin: Math.round(v) }), { min: 0, max: 200, step: 1, width: 60 }), Object.assign(document.createElement('span'), { textContent: 'bars' })),
            section('Panes'),
            toggle('Volume', 'volume'),
          );
        },
      },
      {
        label: 'Shortcuts',
        render: (el) =>
          el.append(
            section('Sync charts'),
            modRow('While panning / zooming, hold', 'syncKey'),
            row('', Object.assign(document.createElement('span'), { textContent: 'All other charts (both windows) show the same time range. CapsLock: sync while it is on.' })),
            section('Drawings'),
            modRow('Show in all charts when held', 'drawAllKey'),
            row('', Object.assign(document.createElement('span'), { textContent: 'Hold while drawing or moving / editing a drawing. Otherwise it stays in its own chart.' })),
            section('Screenshot'),
            modRow('Only the active chart when held', 'screenshotKey'),
            row('', Object.assign(document.createElement('span'), { textContent: 'Camera button or Ctrl+Alt+S: all charts of the window; with this key held, only the active chart.' })),
            ...(isTauri() ? [screenshotFolderRow()] : []),
          ),
      },
    ],
    templates: [
      {
        label: 'Reset to defaults',
        action: () => {
          setSettings({ ...DEFAULT_SETTINGS });
          setTimeZone('UTC');
        },
      },
    ],
    onOk: () => {
      saveSettings(getSettings());
      open = null;
    },
    onCancel: () => {
      setSettings(snapshot);
      setTimeZone(tzSnapshot);
      open = null;
    },
  });
  open = dlg;
  return dlg;
}
