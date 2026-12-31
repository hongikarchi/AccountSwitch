using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AccountSwitch.Desktop
{
    /// <summary>The program window: the AccountSwitch page in WebView2, without browser chrome.</summary>
    internal sealed class ShellForm : Form
    {
        private readonly ShellContext context;
        private readonly PageView view = new PageView { Dock = DockStyle.Fill };
        private readonly LinkLabel problem = new LinkLabel
        {
            Dock = DockStyle.Fill,
            Padding = new Padding(20),
            TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Segoe UI", 11f),
            ForeColor = Color.FromArgb(160, 160, 160),
            LinkColor = Color.White,
            ActiveLinkColor = Color.White,
            Text = "AccountSwitch를 시작하는 중…",
            LinkArea = new LinkArea(0, 0),
        };
        private string origin;
        private string opened;
        private bool ready;
        private bool launching;
        private bool starting;
        private MissingWebView missing;

        public ShellForm(ShellContext context)
        {
            this.context = context;
            Text = "AccountSwitch";
            Icon = ShellContext.AppIcon;
            BackColor = Color.FromArgb(32, 33, 36);
            MinimumSize = new Size(480, 560);
            StartPosition = FormStartPosition.Manual;
            var saved = context.Settings.Window;
            var bounds = saved != null && saved.Length == 4 ? new Rectangle(saved[0], saved[1], saved[2], saved[3]) : Rectangle.Empty;
            if (bounds.Width >= MinimumSize.Width && bounds.Height >= MinimumSize.Height && Array.Exists(Screen.AllScreens, s => s.WorkingArea.IntersectsWith(bounds)))
                Bounds = bounds;
            else
            {
                var area = Screen.PrimaryScreen.WorkingArea;
                Size = new Size(Math.Min(760, area.Width - 80), Math.Min(960, area.Height - 80));
                Location = new Point(area.X + (area.Width - Width) / 2, area.Y + (area.Height - Height) / 2);
            }
            if (context.Settings.Maximized) WindowState = FormWindowState.Maximized;
            Controls.Add(view);
            Controls.Add(problem);
            problem.LinkClicked += (s, e) => ShellContext.OpenExternal(Engine.DownloadPage);
            view.Visible = false;
            _ = Initialize();
        }

        private async System.Threading.Tasks.Task Initialize()
        {
            if (starting || ready) return;
            starting = true;
            try
            {
                // Browser data (the page's session cookie) lives with the user data, not the
                // install folder, which updates replace.
                var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.Data, "webview"));
                await view.EnsureCoreWebView2Async(environment);
            }
            catch (Exception error)
            {
                // What Windows says is English and for whoever looks into it; the window says what to do.
                Log.Write(Log.Shell, "WebView2: " + error);
                if (error is WebView2RuntimeNotFoundException) ShowMissing();
                else ShowProblem("창을 표시하지 못했습니다. AccountSwitch를 종료한 뒤 다시 실행하세요.");
                return;
            }
            finally
            {
                starting = false;
            }
            if (missing != null)
            {
                missing.Dispose();
                missing = null;
                problem.Visible = opened == null;
            }
            var core = view.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("ACCOUNTSWITCH_DEVTOOLS") == "1";
            core.Settings.AreDefaultContextMenusEnabled = core.Settings.AreDevToolsEnabled;
            core.Settings.IsZoomControlEnabled = true;
            // The window shows only the local page; other pages (sign-in addresses) open in the
            // default browser.
            core.NewWindowRequested += (s, e) =>
            {
                e.Handled = true;
                ShellContext.OpenExternal(e.Uri);
            };
            core.NavigationStarting += (s, e) =>
            {
                if (origin == null || e.Uri == origin || e.Uri.StartsWith(origin + "/", StringComparison.Ordinal)) return;
                e.Cancel = true;
                ShellContext.OpenExternal(e.Uri);
            };
            core.WebMessageReceived += OnPageMessage;
            ready = true;
            SetMemory();
            if (opened != null) Navigate(opened);
        }

        /// <summary>A message from the page: only the app's own page, only what SPEC 4 names.</summary>
        private void OnPageMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!IsOwnPage(e.Source)) return;
            Dictionary<string, object> message;
            // An exception out of an event handler would end the program, so none may leave this method.
            try { message = new JavaScriptSerializer().DeserializeObject(e.WebMessageAsJson) as Dictionary<string, object>; }
            catch (Exception) { return; }
            if (message == null || !message.TryGetValue("type", out object type)) return;
            // launcher.pick: only the folder dialog; the page has the engine open the folder in a
            // terminal (SPEC 4) or in Paseo (SPEC 4.1). launcher.show-paseo: the Paseo window to the
            // front, when the engine had no agent to send it to.
            if ("launcher.show-paseo".Equals(type))
            {
                try { ShowPaseo(); } catch (Exception) { }
                return;
            }
            if (!"launcher.pick".Equals(type)) return;
            string provider = message.TryGetValue("provider", out object named) ? named as string : null;
            string title =
                provider == null ? "Paseo로 열 폴더 선택"
                : provider == "claude-cli" ? "Claude Code를 열 폴더 선택"
                : provider == "codex-cli" ? "Codex를 열 폴더 선택"
                : null;
            if (title == null) return;
            if (launching)
            {
                PostToPage(new Dictionary<string, object> { ["type"] = "launcher.failed", ["reason"] = "BUSY" });
                return;
            }
            launching = true;
            try
            {
                string folder = FolderPicker.Pick(Handle, title, "이 폴더 열기");
                if (folder == null) return;
                // This window holds the foreground right after the user's choice; let the terminal or
                // Paseo window the engine is about to show take it, or Windows keeps it behind.
                AllowSetForegroundWindow(AnyProcess);
                var picked = new Dictionary<string, object> { ["type"] = "launcher.picked", ["folder"] = folder };
                if (provider != null) picked["provider"] = provider;
                PostToPage(picked);
            }
            catch (Exception)
            {
                PostToPage(new Dictionary<string, object> { ["type"] = "launcher.failed", ["reason"] = "DIALOG_FAILED" });
            }
            finally
            {
                launching = false;
            }
        }

        /// <summary>
        /// Paseo's window to the front, restored if minimized, or Paseo started when it has none (SPEC 4.1). Started from the user's click
        /// on this window, which holds the foreground, so Windows lets it through.
        /// </summary>
        private static void ShowPaseo()
        {
            foreach (var process in System.Diagnostics.Process.GetProcessesByName("Paseo"))
            {
                using (process)
                {
                    IntPtr window = process.MainWindowHandle;
                    if (window == IntPtr.Zero) continue;
                    if (IsIconic(window)) ShowWindow(window, Restore);
                    SetForegroundWindow(window);
                    return;
                }
            }
            // No window: Paseo was quit while its daemon kept running (keepRunningAfterQuit, SPEC
            // 3.3), so the engine found it answering and started nothing. A first start opens one window.
            // The folders of `paseo` in setup-manifest/values.jsonc, in its order.
            foreach (string folder in new[]
            {
                Environment.ExpandEnvironmentVariables(@"%LOCALAPPDATA%\Programs\Paseo"),
                Environment.ExpandEnvironmentVariables(@"%ProgramFiles%\Paseo"),
            })
            {
                string program = Path.Combine(folder, "Paseo.exe");
                if (!File.Exists(program)) continue;
                var start = new System.Diagnostics.ProcessStartInfo(program) { UseShellExecute = false, WorkingDirectory = folder };
                foreach (string name in new[] { "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "PASEO_NODE_ENV" })
                    start.EnvironmentVariables.Remove(name);
                System.Diagnostics.Process.Start(start)?.Dispose();
                return;
            }
        }

        private const int Restore = 9; // SW_RESTORE

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr window);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr window, int command);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);

        private const int AnyProcess = -1; // ASFW_ANY

        [DllImport("user32.dll")]
        private static extern bool AllowSetForegroundWindow(int processId);

        private bool IsOwnPage(string address) =>
            origin != null && address != null && (address == origin || address.StartsWith(origin + "/", StringComparison.Ordinal));

        private void PostToPage(Dictionary<string, object> message)
        {
            try
            {
                if (IsDisposed || view.CoreWebView2 == null || !IsOwnPage(view.CoreWebView2.Source)) return;
                view.CoreWebView2.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(message));
            }
            catch (Exception)
            {
                // The window is closing; there is no page left to tell.
            }
        }

        /// <summary>Show the page (first time: the launch link that signs the window in).</summary>
        public void Open(string url)
        {
            if (url == opened) return;
            opened = url;
            if (ready) Navigate(url);
        }

        private void Navigate(string url)
        {
            var uri = new Uri(url);
            origin = uri.GetLeftPart(UriPartial.Authority);
            problem.Visible = false;
            view.Visible = true;
            // After the first sign-in the session cookie is enough; keep the current page.
            if (view.Source == null || !view.Source.AbsoluteUri.StartsWith(origin, StringComparison.Ordinal))
                view.CoreWebView2.Navigate(url);
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            if (Visible) SetMemory();
        }

        /// <summary>In the tray the page gives memory back, and goes on working (SPEC 2.5, ADR-049).</summary>
        private void SetMemory()
        {
            if (!ready) return;
            try
            {
                view.CoreWebView2.MemoryUsageTargetLevel =
                    Visible ? CoreWebView2MemoryUsageTargetLevel.Normal : CoreWebView2MemoryUsageTargetLevel.Low;
            }
            catch (Exception)
            {
                // A WebView2 too old for it, or one whose process has ended: the window works without.
            }
        }

        /// <summary>Windows Forms tells a control that its window shows, but not that it hides.</summary>
        private sealed class PageView : WebView2
        {
            public void WindowHidden() => OnVisibleChanged(EventArgs.Empty);
        }

        /// <summary>No WebView2 runtime on this PC (SPEC 2.5).</summary>
        private void ShowMissing()
        {
            if (missing != null)
            {
                missing.StillMissing();
                return;
            }
            missing = new MissingWebView(() => _ = Initialize());
            Controls.Add(missing);
            problem.Visible = false;
            view.Visible = false;
            if (!Visible && !context.Quitting) Show();
        }

        public void ShowProblem(string text)
        {
            problem.Text = text;
            int page = text.IndexOf(Engine.DownloadPage, StringComparison.Ordinal);
            problem.LinkArea = page < 0 ? new LinkArea(0, 0) : new LinkArea(page, Engine.DownloadPage.Length);
            // Without WebView2 nothing can be shown anyway, so that stays the one thing to solve.
            // Initialize shows this once it is there.
            if (missing != null) return;
            problem.Visible = true;
            view.Visible = false;
            if (!Visible && !context.Quitting) Show();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            context.Settings.Maximized = WindowState == FormWindowState.Maximized;
            var bounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            context.Settings.Window = new[] { bounds.X, bounds.Y, bounds.Width, bounds.Height };
            try { context.Settings.Save(); } catch { /* Window placement is a convenience. */ }
            switch (QuitGuard.OnClose(e.CloseReason, context.Quitting, context.Settings.Background))
            {
                case CloseAction.HideToTray:
                    e.Cancel = true;
                    Hide();
                    // Only now: before, the window would stand empty for a moment.
                    view.WindowHidden();
                    SetMemory();
                    context.Hidden();
                    return;
                case CloseAction.RequestQuit:
                    e.Cancel = true;
                    context.RequestQuit();
                    return;
            }
            base.OnFormClosing(e);
        }
    }
}
