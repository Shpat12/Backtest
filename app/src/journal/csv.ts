/** Journal CSV export / import (RFC 4180 quoting; times are unix seconds so the file is zone independent). */
import { normalizeTrade } from './model';
import type { JournalTrade } from './model';

export const CSV_COLUMNS = [
  'id', 'symbol', 'side', 'entryTime', 'entryPrice', 'exitTime', 'exitPrice', 'qty', 'sl', 'tp', 'pointValue',
  'pnlPoints', 'pnlUsd', 'r', 'durationSec', 'tags', 'setup', 'notes', 'entryShot', 'exitShot', 'source', 'exitReason', 'note',
] as const;

function esc(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function tradesToCsv(trades: readonly JournalTrade[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const t of trades) {
    const cells = CSV_COLUMNS.map((c) => {
      const v = t[c as keyof JournalTrade];
      if (c === 'tags') return esc((v as string[]).join(';'));
      if (v === null || v === undefined) return '';
      return esc(String(v));
    });
    lines.push(cells.join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/** Parse CSV text into rows of cells (handles quoted cells with commas, quotes and line breaks). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

export function csvToTrades(text: string): { trades: JournalTrade[]; skipped: number } {
  const rows = parseCsv(text);
  if (rows.length === 0) return { trades: [], skipped: 0 };
  const head = rows[0].map((h) => h.trim());
  const trades: JournalTrade[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const o: Record<string, unknown> = {};
    head.forEach((h, i) => {
      const v = r[i] ?? '';
      if (h === 'tags') o[h] = v ? v.split(';').map((x) => x.trim()).filter(Boolean) : [];
      else if (['symbol', 'side', 'id', 'setup', 'notes', 'entryShot', 'exitShot', 'source', 'exitReason', 'note'].includes(h)) o[h] = v;
      else if (v.trim() !== '' && Number.isFinite(Number(v))) o[h] = Number(v);
    });
    const t = normalizeTrade(o as Partial<JournalTrade>);
    if (t) trades.push(t);
    else skipped++;
  }
  return { trades, skipped };
}

/** Merge imported trades into the existing list; trades whose id already exists replace nothing (skipped). */
export function mergeTrades(existing: readonly JournalTrade[], incoming: readonly JournalTrade[]): { merged: JournalTrade[]; added: number } {
  const ids = new Set(existing.map((t) => t.id));
  const add = incoming.filter((t) => !ids.has(t.id));
  return { merged: [...existing, ...add], added: add.length };
}
