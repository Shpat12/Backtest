import { beforeEach, describe, expect, it } from 'vitest';
import type { Drawing } from '../types';
import { DrawingStore, STORAGE_PREFIX } from './DrawingStore';
import { defaultStyle, factoryStyle, normalizeDrawing, resetTemplate, saveTemplate } from './model';

class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length(): number {
    return this.m.size;
  }
  clear(): void {
    this.m.clear();
  }
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  key(i: number): string | null {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
}

const OLD = [
  { id: 'a', symbol: 'X', type: 'trendline', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: { color: '#ff0000', width: 3, dash: 'dotted' } },
  { id: 'b', symbol: 'X', type: 'ray', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: { color: '#2962ff', width: 2, dash: 'solid' } },
  { id: 'c', symbol: 'X', type: 'extended', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: { color: '#2962ff', width: 2, dash: 'solid' } },
  { id: 'd', symbol: 'X', type: 'rect', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: { color: '#00ff00', width: 1, dash: 'solid', fill: 'rgba(0,255,0,0.15)' } },
  { id: 'e', symbol: 'X', type: 'fib', points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: { color: '#787b86', width: 1, dash: 'solid' } },
  { id: 'f', symbol: 'X', type: 'hline', points: [{ time: 1, price: 1 }], style: { color: '#2962ff', width: 2, dash: 'solid' } },
  { id: 'g', symbol: 'X', type: 'vline', points: [{ time: 1, price: 1 }], style: { color: '#2962ff', width: 2, dash: 'solid' } },
  { id: 'bad', symbol: 'X', type: 'nope', points: [], style: {} },
];

describe('old-format migration', () => {
  it('fills defaults and keeps the old look', () => {
    const st = new MemStorage();
    st.setItem(STORAGE_PREFIX + 'X', JSON.stringify(OLD));
    const store = new DrawingStore(st);
    const list = store.get('X');
    expect(list.map((d) => d.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    const by = (id: string): Drawing => list.find((d) => d.id === id)!;
    expect(by('a').style.color).toBe('#ff0000');
    expect(by('a').style.width).toBe(3);
    expect(by('a').style.dash).toBe('dotted');
    expect(by('a').style.extend).toBe('none');
    expect(by('b').style.extend).toBe('right');
    expect(by('c').style.extend).toBe('both');
    expect(by('a').style.text?.text).toBe('');
    expect(by('d').style.fill).toBe('rgba(0,255,0,0.15)');
    expect(by('d').style.fillOn).toBe(true);
    expect(by('d').style.middleLine?.on).toBe(false);
    const fib = by('e').style.fib!;
    expect(fib.levels.length).toBe(24);
    expect(fib.levels.filter((l) => l.on).length).toBe(7);
    expect(by('e').style.dash).toBe('dashed'); // old fib trend lines were always dashed
    expect(by('f').style.showLabel).toBe(true);
    expect(list.every((d) => d.v === 2 && !d.position)).toBe(true);
  });
  it('is idempotent and survives a save / load round trip', () => {
    const st = new MemStorage();
    st.setItem(STORAGE_PREFIX + 'X', JSON.stringify(OLD));
    const a = new DrawingStore(st);
    a.changed('X');
    a.flush();
    const b = new DrawingStore(st);
    expect(b.get('X')).toEqual(a.get('X'));
  });
  it('requires 3 points for positions, and fills position params', () => {
    const d = { id: 'p', symbol: 'X', type: 'long', points: [{ time: 1, price: 1 }], style: { color: '#fff', width: 1, dash: 'solid' } } as Drawing;
    expect(normalizeDrawing(d, 'X')).toBe(false);
    d.points = [{ time: 1, price: 1 }, { time: 2, price: 2 }, { time: 2, price: 0.5 }];
    expect(normalizeDrawing(d, 'X')).toBe(true);
    expect(d.position?.accountSize).toBe(1000);
    expect(d.style.profitColor).toBeTruthy();
  });
});

describe('templates', () => {
  beforeEach(() => {
    (globalThis as { localStorage?: Storage }).localStorage = new MemStorage();
  });
  it('save as default / reset to factory', () => {
    expect(defaultStyle('rect').color).toBe('#2962ff');
    const d: Drawing = { id: 'x', symbol: 'X', type: 'rect', points: [], style: factoryStyle('rect') };
    d.style.color = '#123456';
    d.style.text!.text = 'secret';
    saveTemplate(d);
    const s = defaultStyle('rect');
    expect(s.color).toBe('#123456');
    expect(s.text!.text).toBe(''); // text content is never part of a template
    expect(s.middleLine).toBeTruthy(); // missing parts are filled from factory
    resetTemplate('rect');
    expect(defaultStyle('rect').color).toBe('#2962ff');
  });
});
