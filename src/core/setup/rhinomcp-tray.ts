// Cleanup for versions before 0.3.42, shipped in v0.3.42 on 2026-12-16; remove after 2027-06-16 (PLAN 4).
// Match only the former AccountSwitch command for removal (ADR-013, ADR-039). Never run it.
export const TRAY_PROCESS = 'RhinoMCPTray';

export const CLOSE_TRAY_COMMAND =
  "_-RunPythonScript (import System;P=System.Diagnostics.Process;s=P.GetCurrentProcess().SessionId;[p.Kill() for p in P.GetProcessesByName('" +
  TRAY_PROCESS +
  "') if p.SessionId==s and not p.HasExited])";
