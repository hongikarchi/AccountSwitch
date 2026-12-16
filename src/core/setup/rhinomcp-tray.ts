// Cleanup for versions before X.Y.Z, shipped in vA.B.C on YYYY-MM-DD; remove after YYYY-MM-DD (PLAN 4, #318: fill at release).
// Match only the former AccountSwitch command for removal (ADR-013, ADR-039). Never run it.
export const TRAY_PROCESS = 'RhinoMCPTray';

export const CLOSE_TRAY_COMMAND =
  "_-RunPythonScript (import System;P=System.Diagnostics.Process;s=P.GetCurrentProcess().SessionId;[p.Kill() for p in P.GetProcessesByName('" +
  TRAY_PROCESS +
  "') if p.SessionId==s and not p.HasExited])";
