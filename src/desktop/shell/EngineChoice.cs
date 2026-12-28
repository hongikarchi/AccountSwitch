namespace AccountSwitch.Desktop
{
    internal enum EngineKind
    {
        /// <summary>AccountSwitch-engine.exe, the first choice.</summary>
        Rust,
        /// <summary>AccountSwitch-setup.exe. The Rust engine starts it for the setup; here it is the way back.</summary>
        Node,
    }

    /// <summary>
    /// Which of the two engines runs (SPEC 2.7), free of any process or window. The Mac app has the
    /// same rule.
    /// </summary>
    internal sealed class EngineChoice
    {
        private const int Restarts = 3;
        private int restarted;

        public EngineKind Kind { get; private set; }

        public EngineChoice(bool earlier)
        {
            Kind = earlier ? EngineKind.Node : EngineKind.Rust;
        }

        /// <summary>
        /// Chooses what to start now that the engine ended by itself, or did not start at all;
        /// false when neither engine keeps running. <paramref name="answered"/>: it had given its address.
        /// </summary>
        public bool Next(bool answered)
        {
            if (answered && restarted < Restarts)
            {
                restarted++;
                return true;
            }
            if (Kind == EngineKind.Node) return false;
            Kind = EngineKind.Node;
            restarted = 0;
            return true;
        }
    }
}
