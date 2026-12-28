/// Which of the two app servers runs, free of any process or window (SPEC 2.5). The Windows program has
/// the same rule.
struct EngineChoice {
    enum Kind: String {
        /// `AccountSwitch-engine`, the first choice.
        case rust = "Rust"
        /// `AccountSwitch-setup`. The Rust engine starts it for the setup; here it is the way back.
        case node = "Node"
    }

    static let restarts = 3
    private(set) var engine: Kind
    private var restarted = 0

    init(earlier: Bool) { engine = earlier ? .node : .rust }

    /// What to start now that the engine ended by itself, or did not start at all. `answered`: it had
    /// given its address. Nothing when neither engine keeps running.
    mutating func next(answered: Bool) -> Kind? {
        if answered && restarted < EngineChoice.restarts {
            restarted += 1
            return engine
        }
        guard engine == .rust else { return nil }
        self = EngineChoice(earlier: true)
        return engine
    }
}
