using System;
using System.IO;
using System.Runtime.InteropServices;

namespace AccountSwitch.Desktop
{
    /// <summary>
    /// After an update Windows keeps showing the old icon of a shortcut, the taskbar's included (#11):
    /// the program's path stays the same, and a running Explorer keeps the picture it read for a path in
    /// memory. This tells Windows that the pictures changed (SPEC 6). Explorer is not restarted and no
    /// shortcut is written.
    /// </summary>
    internal static class ShortcutIcons
    {
        private const string Shortcut = "AccountSwitch.lnk";

        /// <summary>
        /// Runs in Velopack's hook after an update, and at the first start of a version: Velopack writes
        /// the shortcuts again after the hook.
        /// </summary>
        public static void Refresh()
        {
            try
            {
                // Every shortcut takes its picture from the program file, the pinned one included.
                foreach (string program in new[] { System.Windows.Forms.Application.ExecutablePath, Paths.Launcher })
                {
                    int image = Shell_GetCachedImageIndex(program, 0, 0);
                    if (image >= 0) SHUpdateImage(program, 0, 0, image);
                    SHChangeNotify(UpdateItem, PathW | FlushNoWait, program, IntPtr.Zero);
                }
                string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                foreach (string folder in new[]
                {
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    // Where Windows keeps what the user pinned to the taskbar.
                    Path.Combine(roaming, @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
                })
                {
                    string path = Path.Combine(folder, Shortcut);
                    if (File.Exists(path)) SHChangeNotify(UpdateItem, PathW | FlushNoWait, path, IntPtr.Zero);
                }
                // Last, what installers send: Explorer reads every icon it shows again.
                SHChangeNotify(AssociationsChanged, FlushNoWait, null, IntPtr.Zero);
            }
            catch
            {
                // An old picture is no reason to disturb an update or a start.
            }
        }

        private const int UpdateItem = 0x2000; // SHCNE_UPDATEITEM
        private const int AssociationsChanged = 0x08000000; // SHCNE_ASSOCCHANGED
        private const uint PathW = 0x0005; // SHCNF_PATHW
        private const uint FlushNoWait = 0x3000; // SHCNF_FLUSHNOWAIT

        [DllImport("shell32.dll", EntryPoint = "Shell_GetCachedImageIndexW", CharSet = CharSet.Unicode)]
        private static extern int Shell_GetCachedImageIndex(string path, int icon, uint flags);

        [DllImport("shell32.dll", EntryPoint = "SHUpdateImageW", CharSet = CharSet.Unicode)]
        private static extern void SHUpdateImage(string path, int icon, uint flags, int image);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern void SHChangeNotify(int change, uint flags, [MarshalAs(UnmanagedType.LPWStr)] string first, IntPtr second);
    }
}
