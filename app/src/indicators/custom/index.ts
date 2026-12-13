/**
 * Extra built-in indicators. Each lives in its own folder and exports `defs: IndicatorDef[]`;
 * they are registered here and listed in the picker under their groups.
 */
import type { IndicatorDef } from '../types';
import { defs as pda } from './pda';
import { defs as sessions } from './sessions';

export const customIndicators: IndicatorDef[] = [...pda, ...sessions];
