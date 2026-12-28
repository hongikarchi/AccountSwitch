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
    /// its standard input so it ends its sign-in processes cleanly. Which of the two engines it is,
    /// <see cref="EngineChoice"/> says. The events come on any thread.
    /// </summary>
    internal sealed class Engine
    {
        /// <summary>Held while an engine is started or ended, so that there are never two.</summary>
        private readonly object gate = new object();
        private EngineChoice choice = new EngineChoice(false);
        private Process process;
        /// <summary>The program quits: nothing is started any more.</summary>
        private volatile bool quitting;

        public string Url { get; private set; }
        /// <summary>True when another server already used this data folder and we only showed it.</summary>
        public bool Attached { get; private set; }
        /// <summary>The engine gave its address.</summary>
        public event Action<string> Opened;
        /// <summary>There is none for a moment: it ended by itself, or the user changes it.</summary>
        public event Action Restarting;
        /// <summary>Neither engine runs. The text says why.</summary>
        public event Action<string> Failed;

        /// <summary>The user wants the Node engine while this file is there. The Mac app knows the same one.</summary>
        private static string EarlierFile => Path.Combine(Paths.Data, "use-earlier-engine");
        public static bool EarlierChosen => File.Exists(EarlierFile);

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
            lock (gate) StartChosen();
        }

        /// <summary>
        /// Writes the user's choice down and changes the engine at once. It returns once the one before
        /// has ended, which can take 15 seconds. What went wrong before is forgotten: to take the choice
        /// back tries the Rust engine again. An engine of another program stays as it is.
        /// </summary>
        public void ChooseEarlier(bool earlier)
        {
            lock (gate)
            {
                if (quitting) return;
                if (earlier)
                {
                    Directory.CreateDirectory(Paths.Data);
                    File.WriteAllText(EarlierFile, "");
                }
                else File.Delete(EarlierFile);
                if (Attached) return;
                Restarting?.Invoke();
                if (!End())
                {
                    Failed?.Invoke("AccountSwitch 서버가 끝나지 않아 바꾸지 못했습니다. 컴퓨터를 다시 시작하세요.");
                    return;
                }
                choice = new EngineChoice(earlier);
                StartChosen();
            }
        }

        /// <summary>Ends the engine because the program quits.</summary>
        public void Stop()
        {
            quitting = true;
            lock (gate) End();
        }

        private void StartChosen()
        {
            if (quitting) return;
            if (choice.Kind == EngineKind.Rust && EarlierChosen) choice = new EngineChoice(true);
            Attached = false;
            string program = Paths.Engine(choice.Kind);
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
                            ", " + (long)(DateTime.UtcNow - startedAt).TotalSeconds + " s after its start",
                        lastError ?? "종료 코드 " + code,
                        code);
                }
            });
            try
            {
                own.Start();
            }
            catch (Exception error)
            {
                // Missing, or kept from starting, as by a virus scanner.
                GoOn("did not start: " + error.Message, error.Message, 0);
                return;
            }
            process = own;
            own.BeginOutputReadLine();
            own.BeginErrorReadLine();
        }

        /// <summary>The engine ended by itself, or did not start: the choice says what comes now.</summary>
        private void GoOn(string what, string shown, int code)
        {
            var before = choice.Kind;
            bool answered = Url != null;
            Url = null;
            bool another = choice.Next(answered);
            Log.Write(Log.EngineErrors, "[shell] The " + before + " engine " + what + ", " +
                (answered ? "after" : "before") + " it gave its address." +
                (choice.Kind == before ? "" : " The Node engine runs in its place until the app is opened again."));
            if (!another)
            {
                Failed?.Invoke(answered
                    ? "AccountSwitch 서버가 계속 꺼집니다(코드 " + code + "). 프로그램을 다시 실행하세요."
                    : "AccountSwitch 서버를 시작하지 못했습니다: " + shown);
                return;
            }
            // Before the first page there is nothing to take off the screen.
            if (answered) Restarting?.Invoke();
            StartChosen();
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
                if (current.WaitForExit(15000)) return true;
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
        /// the PC is left as it was (Velopack allows 30 s). Accounts stay in the data folder. The Node
        /// engine does it when the Rust one is missing, crashes or hangs, but not when that one refuses
        /// (exit code 1): it had a reason, such as a login that it cannot reach (ADR-056).
        /// </summary>
        public static void RestoreDefaultLogin()
        {
            var kinds = EarlierChosen ? new[] { EngineKind.Node } : new[] { EngineKind.Rust, EngineKind.Node };
            foreach (var kind in kinds)
            {
                try
                {
                    string program = Paths.Engine(kind);
                    var start = new ProcessStartInfo(program, "--restore-default-login")
                    {
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WorkingDirectory = Path.GetDirectoryName(program),
                    };
                    using (var process = Process.Start(start))
                    {
                        if (process.WaitForExit(kind == EngineKind.Rust ? 15000 : 10000))
                        {
                            if (process.ExitCode == 0 || process.ExitCode == 1) return;
                            continue;
                        }
                        process.Kill();
                        if (!process.WaitForExit(2000)) return;
                    }
                }
                catch
                {
                    // Uninstalling goes on; the original login stays in the data folder.
                }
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
