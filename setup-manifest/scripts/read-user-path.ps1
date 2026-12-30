# The user PATH as it stands in the registry, with its %VARIABLES%.
$ErrorActionPreference='Stop';
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);
$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment');
$v=$null;
if($k){$v=$k.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)};
@{value=$v}|ConvertTo-Json -Compress
