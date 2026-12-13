import type { ChartPaneHandle, CreateIndicatorSystem, IndicatorSystem } from '../types';
import { PaneController } from './controller';
import type { ControllerHost } from './controller';
import { K_HIDDEN, loadHidden, loadTemplate, saveHidden } from './storage';
import { onExternalKey } from '../sync';
import { openPicker, openSettingsDialog } from './ui';
import { registerIndicator } from './registry';
import { customIndicators } from './custom';
import { demoIndicator } from './demo';

for (const d of customIndicators) registerIndicator(d);
// dev-only stress indicator: hidden unless ?devind=1
if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('devind') === '1') registerIndicator(demoIndicator);

export { refreshIndicator, registerIndicator, unregisterIndicator, getIndicator, listIndicators, onRegistryChanged } from './registry';
export type { Graphics, GBox, GLine, GLabel, GMarker, GBarColor, IndicatorResult, ComputeContext, IndicatorDef, InputDef, PlotDef, LevelDef, FillDef, IndicatorInstance, InputValues, SourceName } from './types';

export const createIndicatorSystem: CreateIndicatorSystem = ({ backend }): IndicatorSystem => {
  let hidden = loadHidden();
  const ctrls = new Map<string, PaneController>();

  // "hide all indicators" toggled in the other window
  onExternalKey((key) => {
    if (key !== null && key !== K_HIDDEN) return;
    const h = loadHidden();
    if (h === hidden) return;
    hidden = h;
    for (const c of ctrls.values()) c.refreshVisibility();
  });

  const host: ControllerHost = {
    backend,
    isHidden: () => hidden,
    template: (defId) => loadTemplate(defId),
    openSettings: (ctrl, uid) => openSettingsDialog(ctrl, uid),
  };

  return {
    attach(pane: ChartPaneHandle) {
      ctrls.get(pane.id)?.destroy();
      const c = new PaneController(pane, host);
      ctrls.set(pane.id, c);
      return () => {
        c.destroy();
        if (ctrls.get(pane.id) === c) ctrls.delete(pane.id);
      };
    },
    openDialog(pane: ChartPaneHandle) {
      const c = ctrls.get(pane.id);
      if (!c) return;
      openPicker((def) => {
        c.add(def.id);
      });
    },
    setHidden(h: boolean) {
      hidden = h;
      saveHidden(h);
      for (const c of ctrls.values()) c.refreshVisibility();
    },
    isHidden: () => hidden,
  };
};
