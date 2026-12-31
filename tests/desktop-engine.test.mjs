// How the Windows program starts its engine and gives it up (SPEC 2.7). Its part for that is built into a
// small program of its own, without a window; the engine is a stand-in, the same program under another
// name, that does what a test says. So no real engine starts, and no real login is near.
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
const ENGINE = 'AccountSwitch-engine';
// The second engine of version 0.3.53 and 0.3.54, and the file by which a person chose it.
const [EARLIER, CHOICE] = ['AccountSwitch-setup', 'use-earlier-engine'];
const PARTS = ['Engine.cs', 'Log.cs', 'Paths.cs'];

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
        if (does[0] == "code") {
            var end = does[1].Split(new[] { ' ' }, 2);
            if (end.Length > 1) Utf8(Console.OpenStandardError()).WriteLine(end[1]);
            return int.Parse(end[0]);
        }
        if (does[0] == "deaf") Thread.Sleep(Timeout.Infinite);
        if (does[0] == "silent" || does[0] == "late") Console.OpenStandardInput().CopyTo(Stream.Null);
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
        engine.Failed += text => Say("failed " + text.Replace("\\n", "|"));
        int heard = 0;
        foreach (string step in steps) {
            switch (step) {
                case "start": engine.Start(); break;
                case "stop": engine.Stop(); break;
                case "restore": Engine.RestoreDefaultLogin(); break;
                case "later": Thread.Sleep(2500); break;
                case "it ends while another holds the gate":
                case "it ends while the program quits":
                    // .NET calls Exited with the process locked, and Stop waits for that lock with the gate held.
                    object Of(string field) => typeof(Engine).GetField(field, BindingFlags.NonPublic | BindingFlags.Instance).GetValue(engine);
                    Task quit = null;
                    lock (Of("gate")) {
                        var own = (Process)Of("process");
                        own.StandardInput.Close();
                        Thread.Sleep(2500);
                        bool free = Monitor.TryEnter(own);
                        if (free) Monitor.Exit(own);
                        Say(free ? "free" : "locked");
                        if (step.EndsWith("quits")) quit = Task.Run(engine.Stop);
                        Thread.Sleep(300);
                    }
                    quit?.Wait();
                    break;
                case "gone?":
                    try { new FileStream(Path.Combine(Paths.Data, "only"), FileMode.Open, FileAccess.ReadWrite, FileShare.None).Dispose(); Say("gone"); }
                    catch (IOException) { Say("still there"); }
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
 * Lets the program do `steps` with an engine that does `plan`, one line for each start; undefined for a
 * file that is not there. `broken`: the file is no program. `earlier`: with what a version with two
 * engines left. What it said, which engines ran, and its error log.
 */
async function drive({ plan, broken, earlier, limits }, ...steps) {
  const place = join(root, 'case' + ++count);
  const data = join(place, 'data');
  const engines = join(place, 'engine');
  for (const folder of [data, engines]) mkdirSync(folder, { recursive: true });
  for (const [name, does] of [
    [ENGINE, plan],
    [EARLIER, earlier && ['runs']],
  ]) {
    if (!does) continue;
    copyFileSync(join(built, 'Probe.exe'), join(engines, name + '.exe'));
    writeFileSync(join(data, name + '.plan'), does.join('\n') + '\n');
  }
  if (broken) writeFileSync(join(engines, ENGINE + '.exe'), 'no program');
  if (earlier) writeFileSync(join(data, CHOICE), '');
  const { stdout } = await promisify(execFile)(join(built, 'Probe.exe'), steps, {
    env: {
      ...process.env,
      ACCOUNTSWITCH_DATA: data,
      ACCOUNTSWITCH_ENGINE: join(engines, ENGINE + '.exe'),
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
    chosen: existsSync(join(data, CHOICE)),
  };
}
const STARTS = ENGINE + ' --desktop';
const ENDS = ENGINE + ' ended';
const OPENED = 'opened ' + ENGINE;
/** What the window shows when the engine is given up. */
const givenUp = (first, why) =>
  [
    'failed ' + first,
    '',
    "트레이 아이콘의 메뉴에서 '종료'를 누른 뒤 다시 실행하세요.",
    '그래도 같으면 아래 주소에서 새로 받아 설치하세요.',
    '계정과 키는 그대로 남습니다.',
    '',
    'https://github.com/hongikarchi/AccountSwitch/releases/latest',
    '',
    `(${why})`,
  ].join('|');
const notStarted = (why) => givenUp('AccountSwitch를 시작하지 못했습니다.', why);

test('how the Windows program runs its engine', { skip: !windows, concurrency: 4 }, async (t) => {
  const its = [
    [
      'it starts with the program and has ended before the program is gone',
      async () => {
        const it = await drive(
          { plan: ['slow'] },
          ...['start', '=opened', 'running?', 'stop', 'running?'],
        );
        assert.deepEqual(it.said, [OPENED, 'runs', 'does not run']);
        assert.deepEqual(it.ran, [STARTS, ENDS]);
        assert.equal(it.log, '');
      },
    ],
    [
      'who had chosen the earlier engine gets this one, and nothing starts what is left of that one',
      async () => {
        const it = await drive(
          { plan: ['runs', 'code 0'], earlier: true },
          ...['start', '=opened', 'stop', 'restore'],
        );
        assert.deepEqual(it.said, [OPENED]);
        assert.deepEqual(it.ran, [STARTS, ENDS, ENGINE + ' --restore-default-login']);
        assert.equal(it.log, '');
        assert.equal(it.chosen, true, 'the file of the user stays');
        const without = await drive({ earlier: true }, 'start', '=failed', 'restore');
        assert.deepEqual(without.ran, []);
      },
    ],
    [
      'without its file, or with one that is no program, the window says at once what to do',
      async () => {
        for (const broken of [false, true]) {
          const it = await drive({ broken }, 'start', '=failed', 'running?');
          const [, why] = /\((.+)\)$/.exec(it.said[0]);
          assert.deepEqual(it.said, [notStarted(why), 'does not run']);
          assert.match(
            it.log,
            /\[shell\] The engine did not start: .+, before it gave its address\./,
          );
        }
      },
    ],
    [
      'when it says itself why it does not start, the window shows that',
      async () => {
        const it = await drive({ plan: ['code 1 켜지 못한 까닭'] }, 'start', '=failed');
        assert.deepEqual(it.said, [
          'failed AccountSwitch 서버를 시작하지 못했습니다: 켜지 못한 까닭',
        ]);
        assert.deepEqual(it.ran, [STARTS]);
        assert.match(it.log, / 켜지 못한 까닭\r?\n/);
        assert.match(it.log, /The engine ended by itself: exit code 1 .+, before it gave its/);
      },
    ],
    [
      'otherwise, as after a crash, the window says what to do',
      async () => {
        for (const [does, code] of [
          ['code 1', 1],
          ['code 101 what a developer reads', 101],
          ['code -1073741819', -1073741819],
        ]) {
          const it = await drive({ plan: [does] }, 'start', '=failed');
          assert.deepEqual(it.said, [notStarted('종료 코드 ' + code)]);
          assert.deepEqual(it.ran, [STARTS]);
        }
      },
    ],
    [
      'one that keeps ending is started three times again',
      async () => {
        const it = await drive({ plan: ['dies'] }, 'start', '=failed', 'running?');
        assert.deepEqual(it.ran, Array(4).fill(STARTS));
        assert.deepEqual(
          it.said.filter((line) => line !== OPENED),
          [
            ...Array(3).fill('restarting'),
            givenUp('AccountSwitch가 자꾸 꺼집니다.', '종료 코드 7'),
            'does not run',
          ],
        );
        assert.equal(it.log.match(/exit code 7 .+, after it gave its address\./g).length, 4);
      },
    ],
    [
      'one that does not come up again is given up at once',
      async () => {
        const it = await drive({ plan: ['dies', 'code 5'] }, 'start', '=failed');
        assert.deepEqual(it.ran, [STARTS, STARTS]);
        assert.equal(it.said.at(-1), notStarted('종료 코드 5'));
      },
    ],
    [
      'an engine of another app is left alone',
      async () => {
        const it = await drive(
          { plan: ['attached'] },
          ...['start', '=opened', 'later', 'running?', 'stop'],
        );
        assert.deepEqual(it.said, [OPENED, 'does not run']);
        assert.deepEqual(it.ran, [STARTS]);
        assert.equal(it.log, '');
      },
    ],
    [
      'to end one never waits for the news that it has ended',
      async () => {
        const it = await drive(
          { plan: ['runs'] },
          ...['start', '=opened', 'it ends while another holds the gate', '=opened', 'stop'],
        );
        assert.deepEqual(it.said.slice(0, 2), [OPENED, 'free']);
      },
    ],
    [
      'nothing is started any more once the program quits',
      async () => {
        const it = await drive(
          { plan: ['runs'] },
          ...['start', '=opened', 'it ends while the program quits', 'later', 'running?'],
        );
        assert.deepEqual(it.ran, [STARTS, ENDS]);
        assert.equal(it.said.at(-1), 'does not run');
      },
    ],
    [
      'one that gives no address in time is told to end and given up',
      async () => {
        const limits = [700, 15_000];
        const it = await drive({ plan: ['silent'], limits }, 'start', '=failed', 'running?');
        assert.deepEqual(it.said, [notStarted('0.7초 동안 답이 없음'), 'does not run']);
        assert.deepEqual(it.ran, [STARTS, ENDS]);
        assert.match(
          it.log,
          /The engine gave no address within 0\.7 seconds and was told to end: exit code 0, before it gave its address\./,
        );
        assert.equal(it.log.match(/\[shell\]/g).length, 1);
      },
    ],
    [
      'an address that comes after it was told to end is not taken',
      async () => {
        const plans = { plan: ['late'], limits: [700, 15_000] };
        const it = await drive(plans, 'start', '=failed', 'later');
        assert.deepEqual(it.said, [notStarted('0.7초 동안 답이 없음')]);
        assert.deepEqual(it.ran, [STARTS, ENDS]);
      },
    ],
    [
      'one that does not end either is ended by force',
      async () => {
        const plans = { plan: ['deaf'], limits: [700, 700] };
        const it = await drive(plans, 'start', '=failed', 'gone?');
        assert.deepEqual(it.said, [notStarted('0.7초 동안 답이 없음'), 'gone']);
        assert.deepEqual(it.ran, [STARTS]);
      },
    ],
    [
      'an address in time and the end of the program take the limit away',
      async () => {
        const limits = [2000, 15_000];
        const [inTime, quit] = await Promise.all([
          drive({ plan: ['runs'], limits }, 'start', '=opened', 'later', 'running?', 'stop'),
          drive({ plan: ['silent'], limits }, 'start', 'stop', 'later'),
        ]);
        assert.deepEqual(inTime.said, [OPENED, 'runs']);
        assert.deepEqual(quit.said, []);
        for (const it of [inTime, quit]) assert.equal(it.log, '');
      },
    ],
    [
      'nothing is said of one that is being ended when the program quits',
      async () => {
        const plans = { plan: ['deaf'], limits: [500, 4000] };
        const it = await drive(plans, 'start', 'later', 'stop', 'later');
        assert.deepEqual([it.said, it.ran, it.log], [[], [STARTS], '']);
      },
    ],
    [
      'the uninstaller asks it once, whatever it answers, and waits 15 seconds at most',
      async () => {
        const asked = async (...plan) => {
          const it = await drive({ plan }, 'restore', 'gone?');
          assert.deepEqual(it.ran, [ENGINE + ' --restore-default-login']);
          assert.deepEqual(it.said, ['gone']);
        };
        await Promise.all(['code 0', 'code 1', 'code -1073741819', 'deaf'].map((it) => asked(it)));
        assert.deepEqual((await drive({}, 'restore')).said, []);
      },
    ],
  ];
  await Promise.all(its.map(([name, work]) => t.test(name, work)));
});
