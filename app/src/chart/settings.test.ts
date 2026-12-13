import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_KEY, loadSettings, mergeSettings, saveSettings } from './settings';

function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

describe('chart settings', () => {
  it('returns defaults for empty / garbage storage', () => {
    expect(loadSettings(fakeStorage())).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(fakeStorage({ [SETTINGS_KEY]: '{oops' }))).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
  it('merges partial data over defaults and drops invalid values', () => {
    const s = mergeSettings({ barType: 'line', fontSize: 14, bodyUp: '#fff', crosshairMode: 'nope', rightMargin: -3, precision: 3, junk: 1, vGridOn: 'yes' });
    expect(s.barType).toBe('line');
    expect(s.fontSize).toBe(14);
    expect(s.bodyUp).toBe('#fff');
    expect(s.crosshairMode).toBe(DEFAULT_SETTINGS.crosshairMode);
    expect(s.rightMargin).toBe(DEFAULT_SETTINGS.rightMargin);
    expect(s.precision).toBe(3);
    expect(s.vGridOn).toBe(true);
    expect((s as unknown as Record<string, unknown>).junk).toBeUndefined();
    expect(mergeSettings({ precision: 9 }).precision).toBe('auto');
  });
  it('round-trips through save / load', () => {
    const st = fakeStorage();
    const s = mergeSettings({ barType: 'hollow', scaleMode: 'log', bgType: 'gradient', precision: 'auto' });
    saveSettings(s, st);
    expect(loadSettings(st)).toEqual(s);
  });
});
