/** Canvas helpers shared by the drawing renderer: dash patterns and aligned / rotated text. */
import type { DrawingText, LineDash } from '../types';

const DASH_SOLID: number[] = [];
export function setDash(ctx: CanvasRenderingContext2D, dash: LineDash, lw: number, r: number): void {
  if (dash === 'dashed') ctx.setLineDash([Math.max(6 * r, lw * 4), Math.max(4 * r, lw * 3)]);
  else if (dash === 'dotted') ctx.setLineDash([lw, Math.max(3 * r, lw * 2)]);
  else ctx.setLineDash(DASH_SOLID);
}

export const FONT_FAMILY = '-apple-system, "Segoe UI", Roboto, sans-serif';

export function fontOf(size: number, bold: boolean, italic: boolean): string {
  return `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px ${FONT_FAMILY}`;
}

const PAD = 5;

/**
 * Draw (possibly multi-line) text along the segment (x1,y1)-(x2,y2) given in CSS px, rotated to its angle.
 * The caller orders the endpoints so the text reads left to right. h = position along the segment
 * (left = start, right = end), v = side of the line (top = above, bottom = below).
 */
export function drawTextAlong(ctx: CanvasRenderingContext2D, st: DrawingText, x1: number, y1: number, x2: number, y2: number, hpr: number, vpr: number): void {
  const text = st.text;
  if (!text) return;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len;
  const uy = dy / len;
  const t = st.h === 'left' ? 0 : st.h === 'right' ? 1 : 0.5;
  const inset = st.h === 'left' ? PAD : st.h === 'right' ? -PAD : 0;
  const ax = x1 + dx * t + ux * inset;
  const ay = y1 + dy * t + uy * inset;
  const fs = st.size * vpr;
  const lh = fs * 1.25;
  const lines = text.indexOf('\n') < 0 ? null : text.split('\n');
  const n = lines ? lines.length : 1;
  const blockH = n * lh;
  const off = PAD * vpr;
  const y0 = st.v === 'top' ? -off - blockH : st.v === 'bottom' ? off : -blockH / 2;
  ctx.save();
  ctx.translate(ax * hpr, ay * vpr);
  ctx.rotate(Math.atan2(dy, dx));
  ctx.font = fontOf(fs, st.bold, st.italic);
  ctx.fillStyle = st.color;
  ctx.textAlign = st.h;
  ctx.textBaseline = 'top';
  if (lines) for (let i = 0; i < n; i++) ctx.fillText(lines[i], 0, y0 + i * lh);
  else ctx.fillText(text, 0, y0);
  ctx.restore();
}

/** Draw text inside the box (CSS px) according to its alignment. */
export function drawTextInBox(ctx: CanvasRenderingContext2D, st: DrawingText, x0: number, y0: number, x1: number, y1: number, hpr: number, vpr: number): void {
  const text = st.text;
  if (!text) return;
  const fs = st.size * vpr;
  const lh = fs * 1.25;
  const lines = text.indexOf('\n') < 0 ? null : text.split('\n');
  const n = lines ? lines.length : 1;
  const blockH = n * lh;
  const pad = PAD * vpr;
  const bx0 = x0 * hpr;
  const bx1 = x1 * hpr;
  const by0 = y0 * vpr;
  const by1 = y1 * vpr;
  const x = st.h === 'left' ? bx0 + pad : st.h === 'right' ? bx1 - pad : (bx0 + bx1) / 2;
  const y = st.v === 'top' ? by0 + pad : st.v === 'bottom' ? by1 - pad - blockH : (by0 + by1) / 2 - blockH / 2;
  ctx.font = fontOf(fs, st.bold, st.italic);
  ctx.fillStyle = st.color;
  ctx.textAlign = st.h;
  ctx.textBaseline = 'top';
  if (lines) for (let i = 0; i < n; i++) ctx.fillText(lines[i], x, y + i * lh);
  else ctx.fillText(text, x, y);
}
