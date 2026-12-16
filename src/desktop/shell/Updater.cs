using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Velopack;
using Velopack.Sources;

namespace AccountSwitch.Desktop
{
    /// <summary>
    /// Self-update (Velopack): check, download in the background, then apply on restart or at exit.
    /// Feed: GitHub Releases of the public repository, or a folder/URL override for testing.
    /// </summary>
    internal sealed class Updater
    {
        public const string ReleaseRepository = "https://github.com/hongikarchi/AccountSwitch";
        private readonly Manager manager;
        private readonly object gate = new object();
        private volatile VelopackAsset ready;
        private Task running;
        public string State { get; private set; } = "idle";
        public string Available => ready?.Version.ToString();
        public string Downloading { get; private set; }
        public string Error { get; private set; }
        public DateTime? CheckedAt { get; private set; }
        public event Action Changed;

        public Updater(string source)
        {
            try
            {
                manager = string.IsNullOrWhiteSpace(source)
                    ? new Manager(new GithubSource(ReleaseRepository, null, false))
                    : new Manager(source.Trim());
                // A build run outside an installation cannot update itself.
                if (!manager.IsInstalled) State = "unavailable";
                else if ((ready = manager.UpdatePendingRestart) != null) State = "ready";
            }
            catch (Exception error)
            {
                State = "unavailable";
                Error = error.Message;
            }
        }

        public Task Check(bool automatic = false)
        {
            lock (gate)
            {
                if (State == "unavailable" || manager.Stopping.IsCancellationRequested) return Task.CompletedTask;
                if (running != null && !running.IsCompleted) return running;
                var now = DateTime.UtcNow;
                if (automatic && now - CheckedAt < TimeSpan.FromHours(1)) return Task.CompletedTask;
                CheckedAt = now;
                return running = Task.Run(Run);
            }
        }

        public Task CheckBeforeRestart() => Task.WhenAny(Check(), Task.Delay(TimeSpan.FromSeconds(5)));

        private async Task Run()
        {
            if (ready == null) Set("checking");
            try
            {
                var info = await manager.CheckForUpdatesAsync().ConfigureAwait(false);
                if (info == null || (ready != null && info.TargetFullRelease.Version <= ready.Version))
                {
                    if (ready == null) Set("current");
                    return;
                }
                manager.Stopping.Token.ThrowIfCancellationRequested();
                Downloading = info.TargetFullRelease.Version.ToString();
                Set(ready == null ? "downloading" : "ready");
                await manager.DownloadUpdatesAsync(info, cancelToken: manager.Stopping.Token).ConfigureAwait(false);
                ready = info.TargetFullRelease;
            }
            catch (Exception error)
            {
                Error = error.Message;
                if (ready == null) Set("error");
            }
            finally
            {
                Downloading = null;
                if (ready != null) Set("ready");
            }
        }

        /// <summary>Replace the program now and start the new version (the caller stops the server first).</summary>
        public void ApplyAndRestart()
        {
            var asset = manager?.StopAndGetReady();
            if (asset != null) manager.ApplyUpdatesAndRestart(asset);
        }

        /// <summary>At exit: apply a downloaded update after this process ends, without restarting.</summary>
        public void ApplyAtExit()
        {
            var asset = manager?.StopAndGetReady();
            if (asset != null) manager.WaitExitThenApplyUpdates(asset, true, false);
        }

        private sealed class Manager : UpdateManager
        {
            public readonly CancellationTokenSource Stopping = new CancellationTokenSource();

            public Manager(IUpdateSource source) : base(source) { }
            public Manager(string source) : base(source) { }

            public VelopackAsset StopAndGetReady()
            {
                Stopping.Cancel();
                return IsInstalled ? UpdatePendingRestart : null;
            }

            // Velopack 1.2.158 runs cleanup even on failure. Keep the previous full
            // package then, and never remove the package selected for exit.
            protected override void CleanPackagesExcept(string assetToKeep)
            {
                if (Stopping.IsCancellationRequested) return;
                if (!File.Exists(assetToKeep) && UpdatePendingRestart is VelopackAsset previous)
                    assetToKeep = Path.Combine(Locator.PackagesDir, previous.FileName);
                base.CleanPackagesExcept(assetToKeep);
            }
        }

        private void Set(string state)
        {
            State = state;
            if (state != "error") Error = null;
            Changed?.Invoke();
        }
    }
}
