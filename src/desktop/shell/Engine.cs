using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AccountSwitch.Desktop
{
    /// <summary>
    /// The app server (engine\...exe --desktop): started hidden as a child process, stopped by closing
    /// its standard input so it ends its sign-in processes cleanly. When it is started again and when it is
    /// given up: SPEC 2.7. The events come on any thread.
    /// </summary>
    internal sealed class Engine
    {
        private const string DoesNotEnd = "AccountSwitch 서버가 끝나지 않아 새로 켜지 못했습니다. 컴퓨터를 다시 시작하세요.";
        public const string DownloadPage = "https://github.com/hongikarchi/AccountSwitch/releases/latest";
        private const int Restarts = 3;

        /// <summary>How long the engine may take to give its address.</summary>
        private readonly TimeSpan startLimit;
        /// <summary>How long it may take to end.</summary>
        private readonly TimeSpan endLimit;
        /// <summary>Held while an engine is started or ended, so that there are never two.</summary>
        private readonly object gate = new object();
        private int restarted;
        private Process process;
        /// <summary>The program quits: nothing is started any more.</summary>
        private volatile bool quitting;

        public string Url { get; private set; }
        /// <summary>True when another server already used this data folder and we only showed it.</summary>
        public bool Attached { get; private set; }
        /// <summary>The engine gave its address.</summary>
        public event Action<string> Opened;
        /// <summary>There is none for a moment: it ended by itself and is started again.</summary>
        public event Action Restarting;
        /// <summary>None runs any more. The text says why, and what to do.</summary>
        public event Action<string> Failed;

        public Engine() : this(TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(15)) { }

        /// <summary>With other limits, for the tests.</summary>
        public Engine(TimeSpan startLimit, TimeSpan endLimit)
        {
            this.startLimit = startLimit;
            this.endLimit = endLimit;
        }

        /// <summary>True while the server this program started runs, so quitting would stop it.</summary>
        public bool RunningOwn
        {
            get
            {
                var current = process;
                if (current == null || Attached) return false;
                try { return !current.HasExited; }
                catch (Exception) { return false; }
            }
        }

        /// <summary>Starts the engine; <see cref="Opened"/> or <see cref="Failed"/> follows.</summary>
        public void Start()
        {
            lock (gate) StartOne();
        }

        /// <summary>Ends the engine because the program quits.</summary>
        public void Stop()
        {
            quitting = true;
            lock (gate) End();
        }

        private void StartOne()
        {
            if (quitting) return;
            Attached = false;
            string program = Paths.Engine;
            var start = new ProcessStartInfo(program, "--desktop")
            {
                WorkingDirectory = Path.GetDirectoryName(program),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                // The window shows its last line, which can be Korean.
                StandardErrorEncoding = System.Text.Encoding.UTF8,
            };
            // The engine hands its environment to what it starts, and some of that runs in Node: npm,
            // the CLIs and their hooks.
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            var own = new Process { StartInfo = start, EnableRaisingEvents = true };
            string lastError = null;
            var startedAt = DateTime.UtcNow;
            var outputEnded = new CountdownEvent(2);
            own.OutputDataReceived += (s, e) =>
            {
                if (e.Data == null)
                {
                    outputEnded.Signal();
                    return;
                }
                var match = Regex.Match(e.Data, @"^AccountSwitch (launch|attached): (http://127\.0\.0\.1:\d+/\S*)$");
                if (!match.Success) return;
                lock (gate)
                {
                    if (!ReferenceEquals(own, process)) return;
                    Attached = match.Groups[1].Value == "attached";
                    Url = match.Groups[2].Value;
                    Opened?.Invoke(Url);
                }
            };
            // The server's error output (crash traces) goes to logs\engine-stderr-YYYY-MM-DD.log.
            own.ErrorDataReceived += (s, e) =>
            {
                if (e.Data == null) outputEnded.Signal();
                if (string.IsNullOrEmpty(e.Data)) return;
                lastError = e.Data;
                Log.Write(Log.EngineErrors, e.Data);
            };
            // .NET holds a lock of the process while it calls this, and End waits for that lock with the
            // gate held. So the gate is waited for on another thread, or both would wait for ever.
            own.Exited += (s, e) => Task.Run(() =>
            {
                int code = SafeExitCode(own);
                // Its last lines can still be on their way: "attached", or why it ended.
                outputEnded.Wait(2000);
                lock (gate)
                {
                    // One that was told to end is not looked at any more, and one that only pointed to
                    // another server ended by design: that one's end is not ours to handle.
                    if (!ReferenceEquals(own, process) || Attached) return;
                    process = null;
                    // The server may end without a word on its error output (#14), so how and when it
                    // ended is written here.
                    GoOn(
                        "ended by itself: exit code " + code + " (0x" + code.ToString("X8") + "), pid " + SafePid(own) +
                            ", " + (long)(DateTime.UtcNow - startedAt).TotalSeconds + " s after its start, " +
                            (Url != null ? "after" : "before") + " it gave its address",
                        "종료 코드 " + code,
                        code == 1 ? lastError : null);
                }
            });
            try
            {
                own.Start();
            }
            catch (Exception error)
            {
                // Missing, or kept from starting, as by a virus scanner.
                GoOn("did not start: " + error.Message + ", before it gave its address", error.Message);
                return;
            }
            process = own;
            own.BeginOutputReadLine();
            own.BeginErrorReadLine();
            // Not on this thread, which can be the window's.
            Task.Delay(startLimit).ContinueWith(_ => EndSilent(own), TaskScheduler.Default);
        }

        /// <summary>The engine hangs when it has given no address by now: it is ended and given up.</summary>
        private void EndSilent(Process own)
        {
            lock (gate)
            {
                // It gave one, or it has ended, is being ended or was followed by another.
                if (!ReferenceEquals(own, process) || Url != null || own.HasExited) return;
                // From here on an address of it is not taken any more.
                bool ended = End();
                if (quitting) return;
                string what = "gave no address within " + startLimit.TotalSeconds + " seconds";
                if (ended)
                {
                    int code = SafeExitCode(own);
                    GoOn(
                        what + " and was told to end: exit code " + code + ", before it gave its address",
                        startLimit.TotalSeconds + "초 동안 답이 없음");
                }
                else
                {
                    Log.Write(Log.EngineErrors, "[shell] The engine " + what + " and does not end.");
                    Failed?.Invoke(DoesNotEnd);
                }
            }
        }

        /// <summary>
        /// The engine ended by itself, or did not start: it is started again, or given up.
        /// <paramref name="refusal"/> is its own word why it does not start (exit code 1), such as a list of
        /// accounts that is damaged: that says what to do, and a new install would not help.
        /// </summary>
        private void GoOn(string what, string why, string refusal = null)
        {
            bool answered = Url != null;
            Url = null;
            Log.Write(Log.EngineErrors, "[shell] The engine " + what + ".");
            if (answered && restarted < Restarts)
            {
                restarted++;
                Restarting?.Invoke();
                StartOne();
            }
            else if (!answered && refusal != null)
                Failed?.Invoke("AccountSwitch 서버를 시작하지 못했습니다: " + refusal);
            else
                Failed?.Invoke(
                    (answered ? "AccountSwitch가 자꾸 꺼집니다." : "AccountSwitch를 시작하지 못했습니다.") + "\n\n" +
                    "트레이 아이콘의 메뉴에서 '종료'를 누른 뒤 다시 실행하세요.\n" +
                    "그래도 같으면 아래 주소에서 새로 받아 설치하세요.\n" +
                    "계정과 키는 그대로 남습니다.\n\n" +
                    DownloadPage + "\n\n" +
                    "(" + why + ")");
        }

        /// <summary>
        /// Tells our engine to end and waits for it; false when it is still there. Two engines must never
        /// renew the same login, so nothing is started after that.
        /// </summary>
        private bool End()
        {
            var current = process;
            if (current == null || Attached) return true;
            process = null;
            Url = null;
            try
            {
                if (current.HasExited) return true;
                // The engine's own wait for an install run must stay below this (SPEC 3.4).
                current.StandardInput.Close();
                if (current.WaitForExit((int)endLimit.TotalMilliseconds)) return true;
                try { current.Kill(); }
                catch (Win32Exception) { /* It is ending. */ }
                return current.WaitForExit(5000);
            }
            catch (InvalidOperationException)
            {
                return true; // Already gone.
            }
        }

        /// <summary>
        /// Before uninstalling: if another account is the CLIs' login, put the original one back so
        /// the PC is left as it was (Velopack allows 30 s). Accounts stay in the data folder.
        /// </summary>
        public static void RestoreDefaultLogin()
        {
            try
            {
                var start = new ProcessStartInfo(Paths.Engine, "--restore-default-login")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WorkingDirectory = Path.GetDirectoryName(Paths.Engine),
                };
                using (var process = Process.Start(start))
                {
                    if (process.WaitForExit(15000)) return;
                    process.Kill();
                    process.WaitForExit(2000);
                }
            }
            catch
            {
                // Uninstalling goes on; the original login stays in the data folder.
            }
        }

        private static string SafePid(Process value)
        {
            try { return value.Id.ToString(); } catch { return "?"; }
        }

        private static int SafeExitCode(Process value)
        {
            try { return value.ExitCode; } catch { return -1; }
        }
    }
}
