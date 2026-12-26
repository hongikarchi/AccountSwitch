import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run only the updater in a disposable Velopack layout. The stand-in Update.exe records
// the real WaitExitThenApplyUpdates arguments instead of installing anything.
test(
  'a pending Windows update survives failure and only moves forward',
  { skip: process.platform !== 'win32' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'update-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const shell = new URL('../src/desktop/shell/', import.meta.url);
    const project = readFileSync(new URL('AccountSwitch.Desktop.csproj', shell), 'utf8');
    const [velopack] = project.match(/<PackageReference Include="Velopack" [^>]+>/);
    copyFileSync(new URL('Updater.cs', shell), join(root, 'Updater.cs'));
    writeFileSync(
      join(root, 'Probe.csproj'),
      `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><TargetFramework>net48</TargetFramework><OutputType>Exe</OutputType></PropertyGroup>
    <ItemGroup>${velopack}<Reference Include="System.IO.Compression" /></ItemGroup>
  </Project>`,
    );
    writeFileSync(
      join(root, 'Probe.cs'),
      `
using System;
using System.IO;
using System.IO.Compression;
using AccountSwitch.Desktop;

class Probe {
    static string Manifest(int n) =>
        $"<package><metadata><id>Probe</id><version>0.3.{n}</version><channel>win</channel></metadata></package>";

    static void Package(string dir, int n) {
        Directory.CreateDirectory(dir);
        using (var zip = new ZipArchive(File.Create($"{dir}/Probe-0.3.{n}-full.nupkg"), ZipArchiveMode.Create))
        using (var writer = new StreamWriter(zip.CreateEntry("Probe.nuspec").Open()))
            writer.Write(Manifest(n));
    }

    static void Main(string[] args) {
        if (args.Length == 0) { Run(); return; }
        var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "apply.txt");
        File.WriteAllLines(path + ".tmp", args);
        File.Move(path + ".tmp", path);
    }

    static void Run() {
        File.WriteAllText("current/sq.version", Manifest(39));
        Package("packages", 40);
        Package("feed", 43);
        Velopack.VelopackApp.Build().SetAutoApplyOnStartup(false).Run();
        var updater = new Updater(Path.GetFullPath("feed"));
        void Ready(int n) {
            if (updater.State != "ready" || updater.Available != $"0.3.{n}" ||
                !File.Exists($"packages/Probe-0.3.{n}-full.nupkg"))
                throw new Exception($"Expected {n}, got {updater.State} {updater.Available} {updater.Error}");
        }
        Ready(40);
        File.WriteAllText("feed/releases.win.json", @"{""Assets"":[{""PackageId"":""Probe"",""Version"":""0.3.43"",""Type"":""Full"",""FileName"":""missing.nupkg""}]}");
        System.Threading.Tasks.Task joined = null;
        updater.Changed += () => {
            if (updater.Downloading == "0.3.43") joined = updater.Check();
        };
        var first = updater.Check();
        first.GetAwaiter().GetResult();
        if (joined != first) throw new Exception("Expected one shared download");
        Ready(40);
        File.Delete("feed/releases.win.json");
        updater.Check(automatic: true).GetAwaiter().GetResult();
        Ready(40);
        updater.CheckBeforeRestart().GetAwaiter().GetResult();
        Ready(43);
        File.Delete("feed/Probe-0.3.43-full.nupkg");
        Package("feed", 41);
        updater.Check().GetAwaiter().GetResult();
        Ready(43);
        File.WriteAllText("feed/releases.win.json", "invalid");
        updater.Check().GetAwaiter().GetResult();
        Ready(43);
        updater.ApplyAtExit();
        System.Threading.SpinWait.SpinUntil(() => File.Exists("apply.txt"), 5000);
    }
}`,
    );
    // The build leaves logs and folders in its temp folder, and its servers would live on with it.
    const temp = join(root, '.temp');
    mkdirSync(temp);
    execFileSync(
      'dotnet',
      ['build', '-o', 'current', '-p:NuGetAudit=false', '--disable-build-servers'],
      { cwd: root, stdio: 'inherit', env: { ...process.env, TEMP: temp, TMP: temp } },
    );
    const exe = join(root, 'current', 'Probe.exe');
    copyFileSync(exe, join(root, 'Update.exe'));
    execFileSync(exe, [], { cwd: root, stdio: 'inherit', timeout: 20000 });
    const args = readFileSync(join(root, 'apply.txt'), 'utf8');
    assert.match(args, /Probe-0\.3\.43-full\.nupkg/);
    assert.match(args, /--norestart/);
  },
);
