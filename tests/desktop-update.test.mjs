import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const shell = new URL('../src/desktop/shell/', import.meta.url);

/** Builds a throwaway program of the shell's own `files` and `probe` into `root`/current. */
function buildProbe(root, files, references, probe) {
  for (const file of files) copyFileSync(new URL(file, shell), join(root, file));
  writeFileSync(
    join(root, 'Probe.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><TargetFramework>net48</TargetFramework><OutputType>Exe</OutputType></PropertyGroup>
    <ItemGroup>${references}</ItemGroup>
  </Project>`,
  );
  writeFileSync(join(root, 'Probe.cs'), probe);
  // The build leaves logs and folders in its temp folder, and its servers would live on with it.
  const temp = join(root, '.temp');
  mkdirSync(temp);
  execFileSync(
    'dotnet',
    ['build', '-o', 'current', '-p:NuGetAudit=false', '--disable-build-servers'],
    { cwd: root, stdio: 'inherit', env: { ...process.env, TEMP: temp, TMP: temp } },
  );
  return join(root, 'current', 'Probe.exe');
}

test(
  'a desktop.json of an older version keeps its values',
  { skip: process.platform !== 'win32' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'desktop-settings-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const exe = buildProbe(
      root,
      ['DesktopSettings.cs', 'Paths.cs', 'EngineChoice.cs'],
      '<Reference Include="System.Web.Extensions" /><Reference Include="System.Windows.Forms" />',
      'class Probe { static void Main() => AccountSwitch.Desktop.DesktopSettings.Load().Save(); }',
    );
    const kept = {
      Autostart: true,
      Background: false,
      TrayHintShown: true,
      NotifiedUpdate: '0.3.50',
      IconVersion: '0.3.51',
      Window: [10, 20, 1200, 800],
      Maximized: true,
    };
    const file = join(root, 'desktop.json');
    writeFileSync(file, JSON.stringify({ UpdateSource: join(root, 'feed'), ...kept }));
    execFileSync(exe, [], { timeout: 20000, env: { ...process.env, ACCOUNTSWITCH_DATA: root } });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), kept);
  },
);

// Run only the updater in a disposable Velopack layout. The stand-in Update.exe records
// the real WaitExitThenApplyUpdates arguments instead of installing anything.
test(
  'a pending Windows update survives failure and only moves forward',
  { skip: process.platform !== 'win32' },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), 'update-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const project = readFileSync(new URL('AccountSwitch.Desktop.csproj', shell), 'utf8');
    const [velopack] = project.match(/<PackageReference Include="Velopack" [^>]+>/);
    const exe = buildProbe(
      root,
      ['Updater.cs'],
      `${velopack}<Reference Include="System.IO.Compression" />`,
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
    copyFileSync(exe, join(root, 'Update.exe'));
    execFileSync(exe, [], { cwd: root, stdio: 'inherit', timeout: 20000 });
    const args = readFileSync(join(root, 'apply.txt'), 'utf8');
    assert.match(args, /Probe-0\.3\.43-full\.nupkg/);
    assert.match(args, /--norestart/);
  },
);
