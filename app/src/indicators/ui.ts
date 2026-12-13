import {
  checkbox, colorPicker, lineStylePicker, numberInput, openDialog, row, section, segmented, select,
} from '../ui/dialog';
import type { DialogHandle } from '../ui/dialog';
import { TIMEFRAMES } from '../types';
import type { PaneController } from './controller';
import { factoryTemplate, normalizeInstance } from './instance';
import type { InstanceTemplate } from './instance';
import { listIndicators } from './registry';
import { saveTemplate } from './storage';
import { SOURCES } from './types';
import type { IndicatorDef, IndicatorInstance, InputDef } from './types';
import './indicators.css';

const GROUP_ORDER = ['Moving averages', 'Oscillators', 'Volatility', 'Volume'];

export function groupedDefs(query: string): { group: string; defs: IndicatorDef[] }[] {
  const q = query.trim().toLowerCase();
  const map = new Map<string, IndicatorDef[]>();
  for (const d of listIndicators()) {
    if (q && !(d.name.toLowerCase().includes(q) || d.shortName.toLowerCase().includes(q) || d.group.toLowerCase().includes(q))) continue;
    if (!map.has(d.group)) map.set(d.group, []);
    map.get(d.group)!.push(d);
  }
  const keys = [...map.keys()].sort((a, b) => {
    const ia = GROUP_ORDER.indexOf(a);
    const ib = GROUP_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
  });
  return keys.map((group) => ({ group, defs: map.get(group)! }));
}

/** "Indicators" picker: search + grouped list; clicking an entry adds it and closes. */
export function openPicker(onPick: (def: IndicatorDef) => void): DialogHandle {
  let dlg: DialogHandle;
  let query = '';
  dlg = openDialog({
    title: 'Indicators',
    width: 520,
    tabs: [
      {
        label: 'Indicators',
        render(body) {
          body.classList.add('ind-picker-body');
          const search = document.createElement('input');
          search.type = 'text';
          search.className = 'dlg-input ind-search';
          search.placeholder = 'Search';
          search.value = query;
          const list = document.createElement('div');
          list.className = 'ind-list';
          const fill = () => {
            list.textContent = '';
            const groups = groupedDefs(query);
            if (groups.length === 0) {
              const e = document.createElement('div');
              e.className = 'ind-empty';
              e.textContent = 'No indicators found';
              list.append(e);
            }
            for (const g of groups) {
              const h = document.createElement('div');
              h.className = 'ind-group';
              h.textContent = g.group;
              list.append(h);
              for (const d of g.defs) {
                const it = document.createElement('div');
                it.className = 'ind-item';
                const sn = document.createElement('span');
                sn.className = 'ind-item-short';
                sn.textContent = d.shortName;
                const nm = document.createElement('span');
                nm.className = 'ind-item-name';
                nm.textContent = d.name;
                it.append(sn, nm);
                it.addEventListener('click', () => {
                  dlg.close();
                  onPick(d);
                });
                list.append(it);
              }
            }
          };
          search.addEventListener('input', () => {
            query = search.value;
            fill();
          });
          body.append(search, list);
          fill();
          setTimeout(() => search.focus(), 0);
        },
      },
    ],
  });
  dlg.el.classList.add('ind-picker');
  return dlg;
}

function inputControl(def: InputDef, inst: IndicatorInstance, onChange: () => void): HTMLElement {
  const set = (v: number | boolean | string) => {
    inst.inputs[def.id] = v;
    onChange();
  };
  const cur = inst.inputs[def.id];
  switch (def.type) {
    case 'int':
    case 'number':
      return numberInput(Number(cur), set, { min: def.min, max: def.max, step: def.step ?? (def.type === 'int' ? 1 : 'any' as unknown as number), width: 90 });
    case 'bool':
      return checkbox(!!cur, set);
    case 'color':
      return colorPicker(String(cur), set);
    case 'select':
      return select(String(cur), def.options as readonly string[], set);
    case 'source':
      return select(String(cur), SOURCES, set);
  }
}

/** Per-instance settings dialog with live preview: Cancel reverts, Ok commits. */
export function openSettingsDialog(ctrl: PaneController, uid: string): void {
  const found = ctrl.find(uid);
  if (!found) return;
  const { def } = found;
  const original = structuredClone(found.inst);
  const work = structuredClone(found.inst);
  let committed = false;
  const push = () => ctrl.update(uid, structuredClone(work), { persist: false });

  const tabs = [] as { label: string; render(b: HTMLElement): void }[];
  if (def.inputs.length) {
    tabs.push({
      label: 'Inputs',
      render(body) {
        for (const i of def.inputs) body.append(row(i.label, inputControl(i, work, push)));
      },
    });
  }
  tabs.push({
    label: 'Style',
    render(body) {
      if (def.plots.length) body.append(section('Plots'));
      for (const p of def.plots) {
        const st = work.plots[p.id];
        const ctl: HTMLElement[] = [colorPicker(st.color, (c) => { st.color = c; push(); })];
        if (p.type === 'histogram') ctl.push(colorPicker(st.negColor ?? st.color, (c) => { st.negColor = c; push(); }));
        if (p.type === 'line' || p.type === 'area') ctl.push(lineStylePicker(st.lineWidth, st.lineStyle, (w, d) => { st.lineWidth = w; st.lineStyle = d; push(); }));
        const lbl = document.createElement('div');
        body.append(row(lbl, ...ctl));
        lbl.append(checkbox(st.visible, (v) => { st.visible = v; push(); }, p.title));
      }
      if (def.graphicsGroups?.length) {
        body.append(section('Graphics'));
        for (const gd of def.graphicsGroups) {
          body.append(
            row(
              gd.title,
              checkbox(work.groups?.[gd.id] ?? gd.visible !== false, (v) => {
                (work.groups ??= {})[gd.id] = v;
                push();
              }),
            ),
          );
        }
      }
      if (def.fills?.length) {
        body.append(section('Fills'));
        for (const f of def.fills) {
          const st = work.fills[f.id];
          const lbl = document.createElement('div');
          body.append(row(lbl, colorPicker(st.color, (c) => { st.color = c; push(); })));
          lbl.append(checkbox(st.visible, (v) => { st.visible = v; push(); }, f.title));
        }
      }
      if (work.levels.length) {
        body.append(section('Levels'));
        work.levels.forEach((l) => {
          const lbl = document.createElement('div');
          body.append(
            row(
              lbl,
              numberInput(l.value, (v) => { l.value = v; push(); }, { width: 70 }),
              colorPicker(l.color, (c) => { l.color = c; push(); }),
              segmented(l.lineStyle, [
                { value: 'solid' as const, label: '───', title: 'Solid' },
                { value: 'dashed' as const, label: '- - -', title: 'Dashed' },
                { value: 'dotted' as const, label: '·····', title: 'Dotted' },
              ], (d) => { l.lineStyle = d; push(); }),
            ),
          );
          lbl.append(checkbox(l.visible, (v) => { l.visible = v; push(); }, 'Level'));
        });
      }
    },
  });
  tabs.push({
    label: 'Visibility',
    render(body) {
      body.append(section('Timeframes'));
      for (const tf of TIMEFRAMES) {
        body.append(
          row(
            tf,
            checkbox(!work.tfHidden.includes(tf), (v) => {
              work.tfHidden = work.tfHidden.filter((x) => x !== tf);
              if (!v) work.tfHidden.push(tf);
              push();
            }),
          ),
        );
      }
    },
  });

  const applyTemplate = (t: Partial<InstanceTemplate>) => {
    const n = normalizeInstance({ ...work, ...t }, def);
    Object.assign(work, n, { uid: work.uid, tfHidden: work.tfHidden, hidden: work.hidden });
    push();
  };

  const dlg = openDialog({
    title: `${def.name}`,
    width: 480,
    tabs,
    templates: [
      {
        label: 'Save as default',
        action: () => saveTemplate(def.id, structuredClone({ inputs: work.inputs, plots: work.plots, levels: work.levels, fills: work.fills })),
      },
      {
        label: 'Reset settings',
        action: () => {
          saveTemplate(def.id, null);
          applyTemplate(factoryTemplate(def));
        },
      },
    ],
    onOk: () => {
      committed = true;
      ctrl.update(uid, structuredClone(work));
    },
    onCancel: () => {
      if (!committed) ctrl.update(uid, original, { persist: false });
    },
  });
  dlg.el.classList.add('ind-settings');
}
