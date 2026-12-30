# The running programs whose file is under one of the paths, or that are node.exe running a script
# from there, each with the programs that started it, innermost first. Command lines can hold
# anything, so they are compared here and never leave. A program of one of the names whose file
# Windows does not tell (another user's, an elevated one) counts.
$ErrorActionPreference='Stop';
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);
$paths=@($env:ACCOUNTSWITCH_PATHS -split '\|');
$names=@($env:ACCOUNTSWITCH_NAMES -split '\|');
$list=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,CreationDate);
$all=@{};
foreach($p in $list){$all[[int]$p.ProcessId]=$p};
$out=@();
foreach($p in $list){
  $hit=!$p.ExecutablePath -and $names -contains $p.Name;
  foreach($f in $paths){
    if($p.ExecutablePath -and $p.ExecutablePath.StartsWith($f,'OrdinalIgnoreCase')){$hit=$true}
    if($p.Name -eq 'node.exe' -and $p.CommandLine -and $p.CommandLine.IndexOf($f,[StringComparison]::OrdinalIgnoreCase) -ge 0){$hit=$true}
  }
  if(!$hit){continue}
  $line=@($p.Name);$c=$p;
  # A parent that started later only got the number of one that ended.
  for($i=0;$i -lt 32;$i++){
    $q=$all[[int]$c.ParentProcessId];
    if(!$q -or $q.ProcessId -eq $c.ProcessId -or $q.CreationDate -gt $c.CreationDate){break}
    $line+=$q.Name;$c=$q
  }
  $out+=,$line
};
ConvertTo-Json -Compress -InputObject @($out)
