import Foundation

enum Paths {
    /// User data, the same folder the app server uses. After an account switch it holds the
    /// user's original CLI login, so nothing here ever deletes it.
    static let data: URL = {
        if let custom = ProcessInfo.processInfo.environment["ACCOUNTSWITCH_DATA"], !custom.isEmpty {
            return URL(fileURLWithPath: custom)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/AccountSwitch")
    }()

    /// The two app servers next to this program (Contents/MacOS). In development
    /// ACCOUNTSWITCH_ENGINE names the first one.
    static func program(of engine: EngineChoice.Kind) -> URL {
        if engine == .rust, let custom = ProcessInfo.processInfo.environment["ACCOUNTSWITCH_ENGINE"],
            !custom.isEmpty
        {
            return URL(fileURLWithPath: custom)
        }
        let name = engine == .rust ? "AccountSwitch-engine" : "AccountSwitch-setup"
        return Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/\(name)")
    }

    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    }
}
