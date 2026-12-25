using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AccountSwitch.Desktop
{
    /// <summary>
    /// The app server (engine\AccountSwitch-engine.exe --desktop): started hidden as a child
    /// process, stopped by closing its standard input so it ends its sign-in processes cleanly.
    /// </summary>
    internal sealed class Engine
    {
        private Process process;
        private bool stopping;
        public string Url { get; private set; }
        /// <summary>True when another server already used this data folder and we only showed it.</summary>
        public bool Attached { get; private set; }
        public event Action<int> Exited;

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

        public Task<string> Start()
        {
            stopping = false;
            Attached = false;
            var ready = new TaskCompletionSource<string>();
            string program = Paths.Engine;
            if (!File.Exists(program)) throw new FileNotFoundException("AccountSwitch server is missing", program);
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
            process = new Process { StartInfo = start, EnableRaisingEvents = true };
            string lastError = null;
            var startedAt = DateTime.UtcNow;
            var outputEnded = new CountdownEvent(2);
            process.OutputDataReceived += (s, e) =>
            {
                if (e.Data == null) outputEnded.Signal();
                var match = e.Data == null ? null : Regex.Match(e.Data, @"^AccountSwitch (launch|attached): (http://127\.0\.0\.1:\d+/\S*)$");
                if (match == null || !match.Success) return;
                Attached = match.Groups[1].Value == "attached";
                Url = match.Groups[2].Value;
                ready.TrySetResult(Url);
            };
            // The server's error output (crash traces) goes to logs\engine-stderr-YYYY-MM-DD.log.
            process.ErrorDataReceived += (s, e) =>
            {
                if (e.Data == null) outputEnded.Signal();
                if (string.IsNullOrEmpty(e.Data)) return;
                lastError = e.Data;
                Log.Write(Log.EngineErrors, e.Data);
            };
            var own = process;
            process.Exited += (s, e) =>
            {
                bool asked = stopping;
                int code = SafeExitCode(own);
                // Its last lines can still be on their way: "attached", or why it ended.
                outputEnded.Wait(2000);
                // The server may end without a word on its error output (#14), so how and when it
                // ended is written here. A server that only pointed to another one ends by design.
                if (!asked && !Attached)
                    Log.Write(Log.EngineErrors, "[shell] The server ended by itself: exit code " + code +
                        " (0x" + code.ToString("X8") + "), pid " + SafePid(own) + ", " +
                        (long)(DateTime.UtcNow - startedAt).TotalSeconds + " s after its start.");
                if (!ready.Task.IsCompleted)
                {
                    ready.TrySetException(new Exception(lastError ?? "exit code " + code));
                    return;
                }
                // An attached server belongs to someone else; its end is not ours to handle.
                if (!stopping && !Attached && ReferenceEquals(own, process)) Exited?.Invoke(code);
            };
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            return ready.Task;
        }

        public void Stop()
        {
            stopping = true;
            var current = process;
            if (current == null) return;
            try
            {
                if (!current.HasExited)
                {
                    // The engine's own wait for an install run must stay below this (SPEC 3.4).
                    current.StandardInput.Close();
                    if (!current.WaitForExit(15000)) current.Kill();
                }
            }
            catch (InvalidOperationException)
            {
                /* Already gone. */
            }
            process = null;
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
