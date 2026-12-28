// Which engine the Windows program runs (SPEC 2.7). Its part for that is built into a small program of
// its own, without a window; the engines are stand-ins, the same program under their two names, that do
// what a test says. So no real engine starts, and no real login is near.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const windows = process.platform === 'win32';
const [RUST, NODE] = ['AccountSwitch-engine', 'AccountSwitch-setup'];
const PARTS = ['Engine.cs', 'EngineChoice.cs', 'Log.cs', 'Paths.cs'];

const PROJECT = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net48</TargetFramework>
    <OutputType>Exe</OutputType>
    <LangVersion>latest</LangVersion>
  </PropertyGroup>
  <ItemGroup><Reference Include="System.Windows.Forms" /></ItemGroup>
</Project>`;

const PROBE = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AccountSwitch.Desktop;

static class Probe {
    static int Main(string[] args) {
        string name = Path.GetFileNameWithoutExtension(System.Reflection.Assembly.GetExecutingAssembly().Location);
        return name == "Probe" ? Drive(args) : Play(name, args[0]);
    }

    static StreamWriter Utf8(Stream stream) => new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = true };

    // An engine: does the next line of its plan, the last one again and again.
    static int Play(string name, string option) {
        string ran = Path.Combine(Paths.Data, "ran");
        FileStream only;
        try { only = new FileStream(Path.Combine(Paths.Data, "only"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException) { File.AppendAllText(ran, "two at once\\n"); return 9; }
        File.AppendAllText(ran, name + " " + option + "\\n");
        string file = Path.Combine(Paths.Data, name + ".plan");
        var plan = File.ReadAllLines(file);
        if (plan.Length > 1) File.WriteAllLines(file, plan.Skip(1));
        var does = plan[0].Split(new[] { ' ' }, 2);
        var output = Utf8(Console.OpenStandardOutput());
        if (does[0] == "ends") {
            Utf8(Console.OpenStandardError()).WriteLine(does[1]);
            return 1;
        }
        if (does[0] == "code") return int.Parse(does[1]);
        if (does[0] == "deaf") Thread.Sleep(Timeout.Infinite);
        if (does[0] == "silent" || does[0] == "late") Console.OpenStandardInput().CopyTo(Stream.Null);
        if (does[0] == "tardy") Thread.Sleep(1500);
        if (does[0] != "silent") output.WriteLine("AccountSwitch " + (does[0] == "attached" ? "attached" : "launch") + ": http://127.0.0.1:1/#" + name);
        if (does[0] == "attached") return 0;
        if (does[0] == "dies") return 7;
        Console.OpenStandardInput().CopyTo(Stream.Null);
        if (does[0] == "slow") Thread.Sleep(1500);
        File.AppendAllText(ran, name + " ended\\n");
        GC.KeepAlive(only);
        return 0;
    }

    // The window program: does its arguments one after the other. "=text" waits until it said that.
    static int Drive(string[] steps) {
        var output = Utf8(Console.OpenStandardOutput());
        var said = new List<string>();
        void Say(string line) { lock (said) { said.Add(line); output.WriteLine(line); } }
        // How long an engine may take to give its address and to end, when a test says so.
        var limits = Environment.GetEnvironmentVariable("LIMITS");
        var spans = limits?.Split(' ').Select(it => TimeSpan.FromMilliseconds(int.Parse(it))).ToArray();
        var engine = spans == null ? new Engine() : new Engine(spans[0], spans[1]);
        engine.Opened += url => Say("opened " + url.Split('#')[1]);
        engine.Restarting += () => Say("restarting");
        engine.Failed += text => Say("failed " + text);
        int heard = 0;
        foreach (string step in steps) {
            switch (step) {
                case "start": engine.Start(); break;
                case "earlier": engine.ChooseEarlier(true); break;
                case "rust": engine.ChooseEarlier(false); break;
                case "rust, and quit meanwhile":
                    var change = Task.Run(() => engine.ChooseEarlier(false));
                    Thread.Sleep(300);
                    engine.Stop();
                    change.Wait();
                    break;
                case "stop": engine.Stop(); break;
                case "restore": Engine.RestoreDefaultLogin(); break;
                case "later": Thread.Sleep(2500); break;
                case "it ends while another holds the gate":
                    // .NET calls Exited with the process locked, and Stop waits for that lock with the gate held.
                    object Of(string field) => typeof(Engine).GetField(field, BindingFlags.NonPublic | BindingFlags.Instance).GetValue(engine);
                    lock (Of("gate")) {
                        var own = (Process)Of("process");
                        own.StandardInput.Close();
                        Thread.Sleep(2500);
                        bool free = Monitor.TryEnter(own);
                        if (free) Monitor.Exit(own);
                        Say(free ? "free" : "locked");
                    }
                    break;
                case "running?": Say(engine.RunningOwn ? "runs" : "does not run"); break;
                default:
                    var late = DateTime.UtcNow.AddSeconds(30);
                    for (bool found = false; !found; Thread.Sleep(20)) {
                        lock (said) for (; !found && heard < said.Count; heard++) found = said[heard].StartsWith(step.Substring(1));
                        if (DateTime.UtcNow > late) { Say("never came: " + step); return 1; }
                    }
                    break;
            }
        }
        return 0;
    }
}`;

let root;
let built;
before(() => {
  if (!windows) return;
  root = mkdtempSync(join(tmpdir(), 'desktop-engine-'));
  const source = join(root, 'source');
  const temp = join(root, 'temp');
  for (const folder of [source, temp]) mkdirSync(folder);
  for (const part of PARTS)
    copyFileSync(new URL('../src/desktop/shell/' + part, import.meta.url), join(source, part));
  writeFileSync(join(source, 'Probe.csproj'), PROJECT);
  writeFileSync(join(source, 'Probe.cs'), PROBE);
  built = join(root, 'built');
  // The build leaves logs and folders in its temp folder, and its servers would live on with it.
  execFileSync('dotnet', ['build', '-o', built, '--disable-build-servers'], {
    cwd: source,
    stdio: 'inherit',
    env: { ...process.env, TEMP: temp, TMP: temp },
  });
});
after(() => root && rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

let count = 0;
/**
 * Lets the program do `steps` with engines that do `rust` and `node`, one line for each start;
 * undefined for a file that is not there. What it said, which engines ran, and its error log.
 */
async function drive({ rust, node, chosen, limits }, ...steps) {
  const place = join(root, 'case' + ++count);
  const data = join(place, 'data');
  const engines = join(place, 'engine');
  for (const folder of [data, engines]) mkdirSync(folder, { recursive: true });
  for (const [name, plan] of [
    [RUST, rust],
    [NODE, node],
  ]) {
    if (!plan) continue;
    copyFileSync(join(built, 'Probe.exe'), join(engines, name + '.exe'));
    writeFileSync(join(data, name + '.plan'), plan.join('\n') + '\n');
  }
  const choice = join(data, 'use-earlier-engine');
  if (chosen) writeFileSync(choice, '');
  const { stdout } = await promisify(execFile)(join(built, 'Probe.exe'), steps, {
    env: {
      ...process.env,
      ACCOUNTSWITCH_DATA: data,
      ACCOUNTSWITCH_ENGINE: join(engines, RUST + '.exe'),
      ...(limits ? { LIMITS: limits.join(' ') } : {}),
    },
    windowsHide: true,
    timeout: 60_000,
  });
  const lines = (text) => text.split(/\r?\n/).filter(Boolean);
  const logs = join(data, 'logs');
  return {
    said: lines(stdout),
    ran: existsSync(join(data, 'ran')) ? lines(readFileSync(join(data, 'ran'), 'utf8')) : [],
    log: existsSync(logs)
      ? readdirSync(logs)
          .map((name) => readFileSync(join(logs, name), 'utf8'))
          .join('')
      : '',
    chosen: existsSync(choice),
  };
}
const desktop = (name) => name + ' --desktop';

test('which engine the Windows program runs', { skip: !windows, concurrency: 4 }, async (t) => {
  const its = [
    [
      'the Rust engine, and the other one while the user wants it',
      async () => {
        const plans = { rust: ['slow'], node: ['slow'] };
        const it = await drive(
          plans,
          ...['start', '=opened', 'running?', 'earlier', '=opened', 'rust', '=opened'],
          ...['stop', 'running?'],
        );
        assert.deepEqual(it.said, [
          'opened ' + RUST,
          'runs',
          'restarting',
          'opened ' + NODE,
          'restarting',
          'opened ' + RUST,
          'does not run',
        ]);
        // Each one has ended before the next one starts.
        const both = (name) => [desktop(name), name + ' ended'];
        assert.deepEqual(it.ran, [...both(RUST), ...both(NODE), ...both(RUST)]);
        assert.equal(it.chosen, false);
        assert.equal(it.log, '');
      },
    ],
    [
      'the choice stays for the next start',
      async () => {
        const first = await drive(
          { rust: ['runs'], node: ['runs'] },
          ...['start', '=opened', 'earlier', '=opened', 'stop'],
        );
        assert.equal(first.chosen, true);
        const next = await drive(
          { rust: ['runs'], node: ['runs'], chosen: true },
          ...['start', '=opened', 'stop'],
        );
        assert.deepEqual(next.said, ['opened ' + NODE]);
      },
    ],
    [
      'without the file of the Rust engine the other one comes at once',
      async () => {
        const it = await drive({ node: ['runs'] }, 'start', '=opened', 'stop');
        assert.deepEqual(it.said, ['opened ' + NODE]);
        assert.match(it.log, /\[shell\] The Rust engine did not start: .+, before it gave its/);
        assert.match(it.log, /The Node engine runs in its place/);
      },
    ],
    [
      'and when it ends before it gave its address',
      async () => {
        const it = await drive(
          { rust: ['ends 켜지 못한 까닭'], node: ['runs'] },
          ...['start', '=opened', 'stop'],
        );
        assert.deepEqual(it.said, ['opened ' + NODE]);
        assert.deepEqual(it.ran, [desktop(RUST), desktop(NODE), NODE + ' ended']);
        assert.match(it.log, / 켜지 못한 까닭\r?\n/);
        assert.match(it.log, /The Rust engine ended by itself: exit code 1 .+, before it gave its/);
      },
    ],
    [
      'one that keeps ending is started three times again, then the other one',
      async () => {
        const it = await drive({ rust: ['dies'], node: ['dies'] }, 'start', '=failed', 'running?');
        const four = (name) => Array(4).fill(desktop(name));
        assert.deepEqual(it.ran, [...four(RUST), ...four(NODE)]);
        assert.equal(it.said.filter((line) => line === 'restarting').length, 7);
        assert.deepEqual(it.said.slice(-2), [
          'failed AccountSwitch 서버가 계속 꺼집니다(코드 7). 프로그램을 다시 실행하세요.',
          'does not run',
        ]);
        assert.equal(it.log.match(/The Node engine runs in its place/g).length, 1);
      },
    ],
    [
      'when neither starts the window says why',
      async () => {
        const it = await drive({ rust: ['ends one'], node: ['ends 까닭'] }, 'start', '=failed');
        assert.deepEqual(it.said, ['failed AccountSwitch 서버를 시작하지 못했습니다: 까닭']);
        const none = await drive({}, 'start', '=failed');
        assert.match(none.said.join(), /^failed AccountSwitch 서버를 시작하지 못했습니다: .+/);
      },
    ],
    [
      'to take the choice back tries the Rust engine again',
      async () => {
        const it = await drive(
          { rust: ['ends once', 'runs'], node: ['runs'], chosen: false },
          ...['start', '=opened', 'earlier', '=opened', 'rust', '=opened', 'stop'],
        );
        const opened = it.said.filter((line) => line.startsWith('opened'));
        assert.deepEqual(opened, ['opened ' + NODE, 'opened ' + NODE, 'opened ' + RUST]);
      },
    ],
    [
      'an engine of another app is left alone, and the choice counts from the next start',
      async () => {
        const it = await drive(
          { rust: ['attached'], node: ['runs'] },
          ...['start', '=opened', 'running?', 'earlier', 'stop'],
        );
        assert.deepEqual(it.said, ['opened ' + RUST, 'does not run']);
        assert.deepEqual(it.ran, [desktop(RUST)]);
        assert.equal(it.chosen, true);
        assert.equal(it.log, '');
      },
    ],
    [
      'nothing is started any more once the program quits',
      async () => {
        const it = await drive(
          { rust: ['runs'], node: ['slow'], chosen: true },
          ...['start', '=opened', 'rust, and quit meanwhile', 'running?'],
        );
        assert.deepEqual(it.ran, [desktop(NODE), NODE + ' ended']);
        assert.equal(it.said.at(-1), 'does not run');
      },
    ],
    [
      'to end one never waits for the news that it has ended',
      async () => {
        const it = await drive(
          { rust: ['runs'], node: ['runs'] },
          ...['start', '=opened', 'it ends while another holds the gate', '=opened', 'stop'],
        );
        assert.deepEqual(it.said.slice(0, 2), ['opened ' + RUST, 'free']);
      },
    ],
    [
      'a Rust engine that gives no address in time makes room for the other one, which may take longer',
      async () => {
        const plans = { rust: ['silent'], node: ['tardy'], limits: [700, 15_000] };
        const it = await drive(plans, 'start', '=opened', 'later', 'running?', 'stop');
        assert.deepEqual(it.said, ['opened ' + NODE, 'runs']);
        assert.deepEqual(it.ran, [desktop(RUST), RUST + ' ended', desktop(NODE), NODE + ' ended']);
        assert.match(
          it.log,
          /The Rust engine gave no address within 0\.7 seconds and was told to end: exit code 0, before it gave its address\. The Node engine runs/,
        );
        assert.equal(it.log.match(/\[shell\]/g).length, 1);
      },
    ],
    [
      'an address that comes after it was told to end is not taken',
      async () => {
        const plans = { rust: ['late'], node: ['runs'], limits: [700, 15_000] };
        const it = await drive(plans, 'start', '=opened', 'later', 'stop');
        assert.deepEqual(it.said, ['opened ' + NODE]);
        assert.deepEqual(it.ran, [desktop(RUST), RUST + ' ended', desktop(NODE), NODE + ' ended']);
      },
    ],
    [
      'one that does not end either is ended by force first',
      async () => {
        const plans = { rust: ['deaf'], node: ['runs'], limits: [700, 700] };
        const it = await drive(plans, 'start', '=opened', 'stop');
        assert.deepEqual(it.said, ['opened ' + NODE]);
        assert.deepEqual(it.ran, [desktop(RUST), desktop(NODE), NODE + ' ended']);
      },
    ],
    [
      'an address in time, the user’s change and the end of the program take the limit away',
      async () => {
        const limits = [2000, 15_000];
        const [inTime, changed, quit] = await Promise.all([
          drive({ rust: ['runs'], limits }, 'start', '=opened', 'later', 'running?', 'stop'),
          drive(
            { rust: ['silent'], node: ['runs'], limits },
            ...['start', 'earlier', '=opened', 'later', 'running?', 'stop'],
          ),
          drive({ rust: ['silent'], node: ['runs'], limits }, 'start', 'stop', 'later'),
        ]);
        assert.deepEqual(inTime.said, ['opened ' + RUST, 'runs']);
        assert.deepEqual(changed.said, ['restarting', 'opened ' + NODE, 'runs']);
        assert.deepEqual(quit.said, []);
        for (const it of [inTime, changed, quit]) assert.equal(it.log, '');
        assert.ok(!quit.ran.includes(desktop(NODE)));
      },
    ],
    [
      'nothing follows one that is being ended when the program quits',
      async () => {
        const plans = { rust: ['deaf'], node: ['runs'], limits: [500, 4000] };
        const it = await drive(plans, 'start', 'later', 'stop', 'later');
        assert.deepEqual([it.said, it.ran, it.log], [[], [desktop(RUST)], '']);
      },
    ],
    [
      'the uninstaller asks the Rust engine, and the other one only when that cannot answer',
      async () => {
        const asked = async (plans) =>
          (await drive(plans, 'restore')).ran.map((line) => line.split(' ')[0]);
        const node = ['code 0'];
        assert.deepEqual(await asked({ rust: ['code 0'], node }), [RUST]);
        assert.deepEqual(await asked({ rust: ['code 1'], node }), [RUST]);
        assert.deepEqual(await asked({ rust: ['code -1073741819'], node }), [RUST, NODE]);
        assert.deepEqual(await asked({ node }), [NODE]);
        assert.deepEqual(await asked({ rust: ['code 0'], node, chosen: true }), [NODE]);
      },
    ],
  ];
  await Promise.all(its.map(([name, work]) => t.test(name, work)));
});
