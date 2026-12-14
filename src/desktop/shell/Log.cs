using System;
using System.IO;

namespace AccountSwitch.Desktop
{
    /// <summary>Lines for whoever looks into a problem later: logs\NAME-YYYY-MM-DD.log in the data folder (UTC).</summary>
    internal static class Log
    {
        /// <summary>The server's error output (crash traces).</summary>
        public const string EngineErrors = "engine-stderr";
        /// <summary>This program's own problems, such as a window that could not show the page.</summary>
        public const string Shell = "shell";

        private static readonly object Lock = new object();

        public static void Write(string name, string line)
        {
            try
            {
                string folder = Path.Combine(Paths.Data, "logs");
                lock (Lock)
                {
                    Directory.CreateDirectory(folder);
                    File.AppendAllText(
                        Path.Combine(folder, name + "-" + DateTime.UtcNow.ToString("yyyy-MM-dd") + ".log"),
                        DateTime.UtcNow.ToString("o") + " " + line + Environment.NewLine);
                }
            }
            catch
            {
                // Logging never stops the program.
            }
        }
    }
}
