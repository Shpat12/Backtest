import type { IndicatorDef, IndicatorInstance, InputValues, PlotStyle } from './types';

let uidCounter = 0;
export function newUid(): string {
  return `i${Date.now().toString(36)}${(uidCounter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** Style/inputs part of an instance that "Save as default" stores. */
export type InstanceTemplate = Pick<IndicatorInstance, 'inputs' | 'plots' | 'levels' | 'fills'>;

export function factoryTemplate(def: IndicatorDef): InstanceTemplate {
  const inputs: InputValues = {};
  for (const i of def.inputs) inputs[i.id] = i.default;
  const plots: Record<string, PlotStyle> = {};
  for (const p of def.plots) {
    plots[p.id] = { visible: p.visible !== false, color: p.color, negColor: p.negColor, lineWidth: p.lineWidth, lineStyle: p.lineStyle };
  }
  const fills: IndicatorInstance['fills'] = {};
  for (const f of def.fills ?? []) fills[f.id] = { visible: f.visible !== false, color: f.color };
  const levels = (def.levels ?? []).map((l) => ({ visible: l.visible !== false, value: l.value, color: l.color, lineStyle: l.lineStyle ?? 'dashed' }));
  return { inputs, plots, levels, fills };
}

export function createInstance(def: IndicatorDef, tpl?: Partial<InstanceTemplate> | null): IndicatorInstance {
  return normalizeInstance({ uid: newUid(), defId: def.id, ...(tpl ? structuredClone(tpl) : {}) }, def);
}

/** Merge a (possibly stale / partial) persisted instance with the definition's defaults. */
export function normalizeInstance(raw: Partial<IndicatorInstance>, def: IndicatorDef): IndicatorInstance {
  if (def.migrate) raw = def.migrate(raw);
  const f = factoryTemplate(def);
  const inputs: InputValues = { ...f.inputs };
  for (const i of def.inputs) {
    const v = raw.inputs?.[i.id];
    if (v !== undefined && typeof v === typeof i.default) inputs[i.id] = v;
  }
  const plots: Record<string, PlotStyle> = {};
  for (const p of def.plots) plots[p.id] = { ...f.plots[p.id], ...(raw.plots?.[p.id] ?? {}) };
  const fills: IndicatorInstance['fills'] = {};
  for (const fd of def.fills ?? []) fills[fd.id] = { ...f.fills[fd.id], ...(raw.fills?.[fd.id] ?? {}) };
  const levels = f.levels.map((l, i) => ({ ...l, ...(raw.levels?.[i] ?? {}) }));
  let groups: Record<string, boolean> | undefined;
  for (const g of def.graphicsGroups ?? []) {
    const v = raw.groups?.[g.id];
    if (typeof v === 'boolean') (groups ??= {})[g.id] = v;
  }
  return {
    uid: raw.uid ?? newUid(),
    defId: def.id,
    inputs: normalizeInputs(def, inputs),
    plots,
    levels,
    fills,
    tfHidden: Array.isArray(raw.tfHidden) ? [...raw.tfHidden] : [],
    hidden: !!raw.hidden,
    ...(groups ? { groups } : {}),
  };
}

/** Clamp / round values to the schema so compute never sees invalid lengths. */
export function normalizeInputs(def: IndicatorDef, inputs: InputValues): InputValues {
  const out: InputValues = {};
  for (const i of def.inputs) {
    let v = inputs[i.id];
    if (v === undefined) v = i.default;
    if (i.type === 'int' || i.type === 'number') {
      let x = Number(v);
      if (!Number.isFinite(x)) x = i.default;
      if (i.type === 'int') x = Math.round(x);
      if (i.min !== undefined) x = Math.max(i.min, x);
      if (i.max !== undefined) x = Math.min(i.max, x);
      v = x;
    }
    out[i.id] = v;
  }
  return out;
}

export function inputsKey(def: IndicatorDef, inputs: InputValues): string {
  return def.id + '|' + def.inputs.map((i) => String(inputs[i.id])).join('|') + (def.revision ? '|r' + def.revision() : '');
}

/** Legend title: "RSI 14 close", "MACD 12 26 close 9". */
export function legendTitle(def: IndicatorDef, inst: IndicatorInstance): string {
  if (def.legendTitle) return def.legendTitle(inst.inputs);
  const parts: string[] = [def.shortName];
  if (def.titleInputs) {
    for (const id of def.titleInputs) if (inst.inputs[id] !== undefined) parts.push(String(inst.inputs[id]));
    return parts.join(' ');
  }
  for (const i of def.inputs) {
    if (i.type === 'bool' || i.type === 'color') continue;
    if ('inTitle' in i && i.inTitle === false) continue;
    parts.push(String(inst.inputs[i.id]));
  }
  return parts.join(' ');
}
