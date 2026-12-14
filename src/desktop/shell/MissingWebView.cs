using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace AccountSwitch.Desktop
{
    /// <summary>
    /// What the window shows on a PC without the WebView2 runtime (SPEC 2.5): what is missing, a button
    /// to Microsoft's download page, and one that tries again after the install.
    /// </summary>
    internal sealed class MissingWebView : TableLayoutPanel
    {
        /// <summary>Microsoft's page for people who only need the runtime: one download button, in Korean.</summary>
        private const string DownloadPage = "https://developer.microsoft.com/ko-kr/microsoft-edge/webview2/consumer/";

        // A space, so its place is kept and nothing moves when the words appear.
        private readonly Label still = Line(" ", 9f, FontStyle.Regular, Color.White, 0);

        public MissingWebView(Action retry)
        {
            Dock = DockStyle.Fill;
            ColumnCount = 1;
            RowCount = 1;
            ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100f));
            RowStyles.Add(new RowStyle(SizeType.Percent, 100f));
            var lines = new FlowLayoutPanel
            {
                Anchor = AnchorStyles.None,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                FlowDirection = FlowDirection.TopDown,
                WrapContents = false,
            };
            lines.Controls.Add(Line("화면을 보여 줄 프로그램이 없어요", 12f, FontStyle.Bold, Color.White, 10));
            lines.Controls.Add(Line(
                // Broken by hand: the window can be 480 px wide on a screen at 175 %.
                "Microsoft의 무료 프로그램인\n" +
                "Microsoft Edge WebView2 런타임을\n" +
                "내려받아 설치한 뒤 '다시 확인'을 눌러 주세요.",
                9f, FontStyle.Regular, Color.FromArgb(190, 190, 190), 22));
            var download = new PillButton("내려받기 페이지 열기", true);
            download.Click += (s, e) => ShellContext.OpenExternal(DownloadPage);
            var again = new PillButton("다시 확인", false) { Margin = new Padding(8, 0, 0, 0) };
            again.Click += (s, e) => retry();
            var buttons = new FlowLayoutPanel
            {
                Anchor = AnchorStyles.None,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                WrapContents = false,
                Margin = Padding.Empty,
            };
            buttons.Controls.Add(download);
            buttons.Controls.Add(again);
            lines.Controls.Add(buttons);
            still.Margin = new Padding(0, 16, 0, 0);
            lines.Controls.Add(still);
            Controls.Add(lines, 0, 0);
        }

        /// <summary>The answer to 다시 확인 when the runtime is still not there.</summary>
        public void StillMissing() => still.Text = "아직 찾지 못했어요. 설치가 끝난 뒤 다시 눌러 주세요.";

        private static Label Line(string text, float size, FontStyle style, Color color, int below) => new Label
        {
            Text = text,
            Font = new Font("Malgun Gothic", size, style),
            ForeColor = color,
            AutoSize = true,
            Anchor = AnchorStyles.None,
            TextAlign = ContentAlignment.MiddleCenter,
            Margin = new Padding(0, 0, 0, below),
        };

        /// <summary>The page's button shape (DESIGN 5.4) for a window that has no page.</summary>
        private sealed class PillButton : Button
        {
            private readonly bool primary;

            public PillButton(string text, bool primary)
            {
                this.primary = primary;
                Text = text;
                Font = new Font("Malgun Gothic", 9f);
                AutoSize = true;
                AutoSizeMode = AutoSizeMode.GrowAndShrink;
                Padding = new Padding(12, 5, 12, 5);
                Margin = Padding.Empty;
                Cursor = Cursors.Hand;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            }

            protected override void OnPaint(PaintEventArgs e)
            {
                var g = e.Graphics;
                g.Clear(Parent.BackColor);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                var area = new Rectangle(1, 1, Width - 3, Height - 3);
                using (var shape = new GraphicsPath())
                {
                    shape.AddArc(area.X, area.Y, area.Height, area.Height, 90, 180);
                    shape.AddArc(area.Right - area.Height, area.Y, area.Height, area.Height, 270, 180);
                    shape.CloseFigure();
                    if (primary) g.FillPath(Brushes.White, shape);
                    using (var line = new Pen(Focused ? Color.White : Color.FromArgb(120, 120, 120), Focused ? 2f : 1f))
                        if (!primary || Focused) g.DrawPath(line, shape);
                }
                TextRenderer.DrawText(g, Text, Font, ClientRectangle, primary ? Color.Black : Color.White,
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
        }
    }
}
