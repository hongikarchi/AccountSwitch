import { z } from 'zod';
import { powershellPath } from '../system/environment.ts';
import { isRunningHere } from './install-mac.ts';
import { StepStop } from './install-deps.ts';
import type { StepContext } from './install-steps.ts';
import type { UpdateSpec } from './types.ts';

// SPEC 3.13: an update never runs over a program in use. This looks for one and says what to close;
// nothing here ever stops a program.

/**
 * The running programs whose file is under one of the paths, or that are node.exe running a script
 * from there, each with the programs that started it, innermost first. Command lines can hold
 * anything, so they are compared here and never leave. A program of one of the names whose file
 * Windows does not tell (another user's, an elevated one) counts.
 */
const LOOK = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)',
  "$paths=@($env:ACCOUNTSWITCH_PATHS -split '\\|')",
  "$names=@($env:ACCOUNTSWITCH_NAMES -split '\\|')",
  '$list=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,CreationDate)',
  '$all=@{}',
  'foreach($p in $list){$all[[int]$p.ProcessId]=$p}',
  '$out=@()',
  'foreach($p in $list){' +
    '$hit=!$p.ExecutablePath -and $names -contains $p.Name;' +
    'foreach($f in $paths){' +
    "if($p.ExecutablePath -and $p.ExecutablePath.StartsWith($f,'OrdinalIgnoreCase')){$hit=$true}" +
    "if($p.Name -eq 'node.exe' -and $p.CommandLine -and $p.CommandLine.IndexOf($f,[StringComparison]::OrdinalIgnoreCase) -ge 0){$hit=$true}}" +
    'if(!$hit){continue}' +
    '$line=@($p.Name);$c=$p;' +
    // A parent that started later only got the number of one that ended.
    'for($i=0;$i -lt 32;$i++){$q=$all[[int]$c.ParentProcessId];if(!$q -or $q.ProcessId -eq $c.ProcessId -or $q.CreationDate -gt $c.CreationDate){break}$line+=$q.Name;$c=$q}' +
    '$out+=,$line}',
  'ConvertTo-Json -Compress -InputObject @($out)',
].join(';');

const chains = z.array(z.array(z.string()).min(1));

/** Programs a person knows and can close. A terminal only when nothing better is in the line. */
const KNOWN: Record<string, string> = {
  'paseo.exe': 'Paseo',
  'claude.exe': 'Claude Code',
  'codex.exe': 'Codex CLI',
  'code.exe': 'VS Code',
  'cursor.exe': 'Cursor',
  'rhino.exe': 'Rhino',
  'blender.exe': 'Blender',
  'zwcad.exe': 'ZWCAD',
  'ego.exe': 'ego lite',
};
const TERMINALS = ['windowsterminal.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'mintty.exe'];
const MAX_NAMES = 5;

/**
 * What to close, from the lines of programs: the outermost known one of each, a terminal last.
 * `helpers` are the programs of lines without one (bash, node, gh), which nobody can close by hand.
 */
export function whatToClose(lines: string[][]) {
  const known = new Set<string>();
  const helpers = new Set<string>();
  let terminal = false;
  for (const line of lines) {
    const lower = line.map((name) => name.toLowerCase());
    const outermost = [...lower].reverse().find((name) => Object.hasOwn(KNOWN, name));
    if (outermost) known.add(KNOWN[outermost]);
    else if (lower.some((name) => TERMINALS.includes(name))) terminal = true;
    else helpers.add(line[0].replace(/\.exe$/i, ''));
  }
  return { names: [...known, ...(terminal ? ['터미널'] : [])], helpers: [...helpers] };
}

/** The row's sentence: programs a person can close; helpers usually end with them (SPEC 3.13). */
export function inUseMessage(names: string[]) {
  if (!names.length)
    return '뒤에서 일하는 프로그램이 아직 쓰고 있어서 업데이트하지 않았습니다. 잠시 후 다시 누르거나, 안 되면 PC를 다시 시작한 뒤 누르세요.';
  const shown = names.slice(0, MAX_NAMES).join(', ');
  const more = names.length > MAX_NAMES ? ` 외 ${names.length - MAX_NAMES}개` : '';
  return (
    `지금 쓰이고 있어서 업데이트하지 않았습니다. 다음을 끈 뒤 다시 누르세요: ${shown}${more}.` +
    (names.includes(KNOWN['paseo.exe']) ? ' Paseo는 창만 닫지 말고 완전히 끄세요.' : '')
  );
}

const notKnown = () =>
  new StepStop(
    'needs-user',
    'IN_USE_UNKNOWN',
    '지금 쓰고 있는지 확인하지 못해서 업데이트하지 않았습니다. 잠시 후 다시 누르세요.',
  );

/** Ends the item `needs-user` while anything uses what the update replaces, or when that is not known. */
export async function stopIfInUse(context: StepContext, spec: UpdateSpec) {
  if (context.deps.check.platform === 'darwin') {
    const running = await isRunningHere(context, spec.inUse.names[0]);
    if (running === undefined) throw notKnown();
    if (running) throw new StepStop('needs-user', 'IN_USE', inUseMessage([context.item.label]));
    return;
  }
  const { env, home } = context.deps.check;
  const result = await context.exec(
    {
      program: powershellPath(env, home),
      args: ['-NoProfile', '-NonInteractive', '-Command', LOOK],
      env: {
        ...context.childEnv(),
        ACCOUNTSWITCH_PATHS: spec.inUse.paths.map(context.path).join('|'),
        ACCOUNTSWITCH_NAMES: spec.inUse.names.join('|'),
      },
    },
    { label: 'PowerShell: programs in use', quiet: true },
  );
  if (result.code !== 0) throw notKnown();
  let lines: string[][];
  try {
    lines = chains.parse(JSON.parse(result.stdout.trim() || '[]'));
  } catch {
    throw notKnown();
  }
  if (!lines.length) return;
  if (context.item.check.kind === 'file')
    throw new StepStop('needs-user', 'IN_USE', inUseMessage([context.item.label]));
  const { names, helpers } = whatToClose(lines);
  context.log.line(`${context.item.id}: 쓰는 프로그램 ${[...names, ...helpers].join(', ')}`);
  throw new StepStop('needs-user', 'IN_USE', inUseMessage(names));
}
