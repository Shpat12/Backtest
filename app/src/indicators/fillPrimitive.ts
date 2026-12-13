import type { IChartApiBase, ISeriesApi, ISeriesPrimitive, IPrimitivePaneView, Logical, SeriesAttachedParameter, SeriesType, Time } from 'lightweight-charts';

/**
 * Fills the area between two plots (e.g. Bollinger Bands). Holds zero-copy views of the full-data
 * arrays for the current window, so a window shift only swaps two subarrays.
 */
export class FillPrimitive implements ISeriesPrimitive<Time> {
  private upper: Float64Array | null = null;
  private lower: Float64Array | null = null;
  private n = 0;
  private color: string;
  private chart: IChartApiBase<Time> | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private view: IPrimitivePaneView;

  constructor(color: string) {
    this.color = color;
    this.view = {
      zOrder: () => 'bottom',
      renderer: () => ({ draw: (target) => this.draw(target) }),
    };
  }

  attached(p: SeriesAttachedParameter<Time>): void {
    this.chart = p.chart;
    this.series = p.series;
    this.requestUpdate = p.requestUpdate;
  }
  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }
  updateAllViews(): void {}
  paneViews(): readonly IPrimitivePaneView[] {
    return [this.view];
  }

  setData(upper: Float64Array | null, lower: Float64Array | null, n: number): void {
    this.upper = upper;
    this.lower = lower;
    this.n = n;
    this.requestUpdate?.();
  }
  setColor(c: string): void {
    this.color = c;
    this.requestUpdate?.();
  }

  private draw(target: Parameters<NonNullable<ReturnType<IPrimitivePaneView['renderer']>>['draw']>[0]): void {
    const { chart, series, upper, lower, n } = this;
    if (!chart || !series || !upper || !lower || n < 2) return;
    const ts = chart.timeScale();
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const i0 = Math.max(0, Math.floor(range.from) - 1);
    const i1 = Math.min(n - 1, Math.ceil(range.to) + 1);
    if (i1 <= i0) return;
    const xa = ts.logicalToCoordinate(i0 as Logical);
    const xb = ts.logicalToCoordinate((i0 + 1) as Logical);
    if (xa === null || xb === null) return;
    const step = xb - xa;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      ctx.fillStyle = this.color;
      let runStart = -1;
      const flush = (end: number) => {
        if (runStart < 0) return;
        ctx.beginPath();
        let started = false;
        for (let i = runStart; i <= end; i++) {
          const y = series.priceToCoordinate(upper[i]);
          if (y === null) continue;
          const x = (xa + (i - i0) * step) * hr;
          if (!started) { ctx.moveTo(x, y * vr); started = true; } else ctx.lineTo(x, y * vr);
        }
        for (let i = end; i >= runStart; i--) {
          const y = series.priceToCoordinate(lower[i]);
          if (y === null) continue;
          ctx.lineTo((xa + (i - i0) * step) * hr, y * vr);
        }
        ctx.closePath();
        ctx.fill();
        runStart = -1;
      };
      for (let i = i0; i <= i1; i++) {
        const ok = upper[i] === upper[i] && lower[i] === lower[i];
        if (ok) {
          if (runStart < 0) runStart = i;
        } else flush(i - 1);
      }
      flush(i1);
    });
  }
}
