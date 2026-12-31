# The value travels in the environment, so no quoting can break it. Never `setx`: it truncates.
$ErrorActionPreference='Stop';
$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment');
$k.SetValue('Path',$env:ACCOUNTSWITCH_VALUE,[Microsoft.Win32.RegistryValueKind]::ExpandString);
$k.Close()
