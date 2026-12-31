# What this PC says of itself: its two PATHs and user variables, the execution policies, and where
# Blender and ZWCAD are. .NET returns the two paths from HKLM\...\Session Manager\Environment and
# HKCU\Environment with their %VARIABLES% expanded. `reg query` would print them in the console code
# page, which breaks on a Korean user name, so the output is set to UTF-8 here. The Uninstall keys are
# only read, and a key that cannot be read must not cost the rest of the answer.
$ErrorActionPreference='Stop';
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);
$policy=@{};
Get-ExecutionPolicy -List|ForEach-Object{$policy[$_.Scope.ToString()]=$_.ExecutionPolicy.ToString()};
$blender=@();
try{
  $blender=@(Get-ItemProperty -ErrorAction SilentlyContinue -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'|
    Where-Object{$_.DisplayName -like 'Blender*'}|
    ForEach-Object{@{name=[string]$_.DisplayName;version=[string]$_.DisplayVersion;location=[string]$_.InstallLocation}})
}catch{};
# Nothing here goes through COM, which could start ZWCAD. A release's languages are subkeys, and
# a key that is not a release (ZRX) has no Location below it.
$zwcad=@();$zwcadCom=$null;
try{
  if(Test-Path 'HKLM:\SOFTWARE\ZWSOFT\ZWCAD'){
    $zwcad=@(Get-ChildItem 'HKLM:\SOFTWARE\ZWSOFT\ZWCAD'|ForEach-Object{
      $release=$_.PSChildName;
      Get-ChildItem $_.PSPath|ForEach-Object{
        $place=[string]$_.GetValue('Location');
        if($place){
          $saved=@(Get-ItemProperty -ErrorAction SilentlyContinue -Path ('HKCU:\SOFTWARE\ZWSOFT\ZWCAD\'+$release+'\'+$_.PSChildName+'\Profiles\*\Config')|
            Where-Object{$null -ne $_.ISAVEBAK}|ForEach-Object{[string]$_.ISAVEBAK});
          $key='HKCU:\SOFTWARE\ZWSOFT\ZWCAD\'+$release+'\'+$_.PSChildName+'\Applications\AccountSwitchControl';
          $c=Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue;
          $loader=if($c.MANAGED -eq 1 -and $c.LOADCTRLS -eq 2){[string]$c.LOADER}else{''};
          @{version=$release;location=$place;language=$_.PSChildName;control=$loader;backup=($saved -join ',')}
        }
      }
    })
  }
}catch{$zwcad=$null};
try{
  $id=(Get-Item 'Registry::HKEY_CLASSES_ROOT\ZWCAD.Application\CLSID').GetValue('');
  $zwcadCom=[string](Get-Item ('Registry::HKEY_CLASSES_ROOT\CLSID\'+$id+'\LocalServer32')).GetValue('')
}catch{};
@{
  machinePath=[Environment]::GetEnvironmentVariable('Path','Machine');
  userPath=[Environment]::GetEnvironmentVariable('Path','User');
  pythonUtf8=[Environment]::GetEnvironmentVariable('PYTHONUTF8','User');
  documents=[Environment]::GetFolderPath('MyDocuments');
  executionPolicy=$policy;
  blenderInstalls=$blender;
  zwcadInstalls=$zwcad;
  zwcadCom=$zwcadCom
}|ConvertTo-Json -Compress
