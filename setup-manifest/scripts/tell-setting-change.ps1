# WM_SETTINGCHANGE: programs that listen read the user's variables again.
$ErrorActionPreference='Stop';
Add-Type -Namespace AccountSwitch -Name Native -MemberDefinition '[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,UIntPtr w,string l,uint f,uint t,out UIntPtr r);';
$r=[UIntPtr]::Zero;
[void][AccountSwitch.Native]::SendMessageTimeout([IntPtr]0xffff,0x1A,[UIntPtr]::Zero,'Environment',2,5000,[ref]$r)
