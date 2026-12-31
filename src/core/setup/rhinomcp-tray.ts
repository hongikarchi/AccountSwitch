// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
import { checkFacts } from '../setup-manifest.ts';

export const CLOSE_TRAY_COMMAND: string = checkFacts.trayCommand;
