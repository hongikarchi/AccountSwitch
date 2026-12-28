import Foundation
import Testing

@testable import AccountSwitch

// The rule of SPEC 2.7 which app server runs, with shell scripts in place of the two engines: no real
// one is started here, so no login is ever seen. One test after the other (`npm run test:mac`): they
// share the main thread, and some hold it until an engine has ended.

/// Gives its address, and ends when its input closes.
private let works = "echo \"AccountSwitch launch: http://127.0.0.1:1/#$NAME-token\"; cat > /dev/null"
/// Never gives its address, and ends when its input closes.
private let silent = "cat > /dev/null"
private let endsBefore = "echo 'one'; echo '왜 안 되는지' >&2; exit 3"
private let endsAfter = "echo \"AccountSwitch launch: http://127.0.0.1:1/#$NAME-token\"; exit 4"

@MainActor
private final class Trial {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("engines-\(UUID().uuidString)")
    let engine: Engine
    private(set) var opened: [String] = []
    private(set) var failures: [String] = []

    /// The scripts of the two engines; without one its file is missing. Each writes down when it starts
    /// and when it ends.
    init(rust: String?, node: String? = works, patience: TimeInterval = 15, limit: TimeInterval = 30) throws {
        let folder = folder
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for (name, script) in [("Rust", rust), ("Node", node)] {
            guard let script else { continue }
            let text = """
                #!/bin/sh
                NAME=\(name)
                echo $$ > '\(folder.path)/pid'
                echo "$NAME starts" >> '\(folder.path)/runs'
                trap 'echo "$NAME ends" >> "\(folder.path)/runs"' EXIT
                \(script)
                """
            try Data(text.utf8).write(to: folder.appendingPathComponent(name))
            try FileManager.default.setAttributes(
                [.posixPermissions: 0o755], ofItemAtPath: folder.appendingPathComponent(name).path)
        }
        engine = Engine(
            program: { folder.appendingPathComponent($0.rawValue) }, data: folder,
            environment: { ["PATH": "/usr/bin:/bin"] }, patience: patience, addressLimit: limit)
        engine.opened = { [unowned self] in self.opened.append($0.fragment ?? "") }
        engine.failed = { [unowned self] in self.failures.append($0) }
    }

    deinit {
        engine.stop()
        try? FileManager.default.removeItem(at: folder)
    }

    var runs: [String] { lines(of: "runs") }
    var log: String {
        let logs = folder.appendingPathComponent("logs").path
        let names = (try? FileManager.default.contentsOfDirectory(atPath: logs)) ?? []
        return names.flatMap { lines(of: "logs/\($0)") }.joined(separator: "\n")
    }
    var chosen: Bool { FileManager.default.fileExists(atPath: folder.appendingPathComponent("use-earlier-engine").path) }

    func lines(of name: String) -> [String] {
        let text = try? String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8)
        return (text ?? "").split(separator: "\n").map(String.init)
    }

    func until(_ done: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(20)
        while !done() {
            try #require(Date() < deadline, "\(runs) \(opened) \(failures) \(log)")
            try await Task.sleep(nanoseconds: 20_000_000)
        }
    }
}

@Test func afterThreeRestartsTheNodeEngineComesAndGetsThreeOfItsOwn() {
    var choice = EngineChoice(earlier: false)
    var started = [choice.engine]
    while let next = choice.next(answered: true) { started.append(next) }
    #expect(started == [.rust, .rust, .rust, .rust, .node, .node, .node, .node])

    choice = EngineChoice(earlier: false)
    #expect(choice.next(answered: true) == .rust)
    #expect(choice.next(answered: false) == .node, "at once when it does not come up again")
    #expect(choice.next(answered: false) == nil)

    choice = EngineChoice(earlier: true)
    #expect(choice.engine == .node)
    #expect(choice.next(answered: false) == nil, "never back to the Rust engine by itself")
}

@MainActor @Test func theRustEngineComesFirst() async throws {
    let trial = try Trial(rust: works)
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.opened == ["Rust-token"])
    #expect(trial.engine.runningOwn)
    trial.engine.stop()
    #expect(trial.runs == ["Rust starts", "Rust ends"])
    #expect(!trial.engine.runningOwn)
    #expect(trial.log == "")
}

@MainActor @Test(arguments: [nil, endsBefore, "kill -9 $$", "sleep 6 & exit 3"])
func theNodeEngineTakesThePlaceOfOneThatDoesNotComeUp(rust: String?) async throws {
    let trial = try Trial(rust: rust)
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.opened == ["Node-token"])
    #expect(trial.failures.isEmpty)
    #expect(trial.runs.filter { $0 == "Rust starts" }.count == (rust == nil ? 0 : 1))
    #expect(trial.log.contains("[shell] The Rust engine "))
    #expect(trial.log.contains("before it gave its address. The Node engine runs in its place"))
}

@MainActor @Test func aFileThatIsNoProgramIsLikeOneThatIsMissing() async throws {
    let trial = try Trial(rust: works)
    try Data([1, 2, 3]).write(to: trial.folder.appendingPathComponent("Rust"))
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.opened == ["Node-token"])
}

@MainActor @Test func anEngineThatKeepsEndingIsReplacedAfterItsThirdRestart() async throws {
    let trial = try Trial(rust: endsAfter)
    trial.engine.start()
    try await trial.until { trial.opened.last == "Node-token" }
    #expect(trial.opened == Array(repeating: "Rust-token", count: 4) + ["Node-token"])
    // Never two at once.
    #expect(trial.runs == (0..<4).flatMap { _ in ["Rust starts", "Rust ends"] } + ["Node starts"])
    #expect(trial.log.components(separatedBy: "The Node engine runs in its place").count == 2)
    #expect(trial.log.contains("exit code 4, after it gave its address."))
    #expect(!trial.log.contains("token"), "the address is a secret")
}

@MainActor @Test func whenNeitherComesUpTheWindowSaysWhy() async throws {
    let trial = try Trial(rust: nil, node: endsBefore)
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures == ["AccountSwitch 서버를 시작하지 못했습니다: 왜 안 되는지"])
    #expect(trial.runs == ["Node starts", "Node ends"])
}

@MainActor @Test func whenBothKeepEndingTheWindowSaysItOnce() async throws {
    let trial = try Trial(rust: nil, node: "echo 'an old line' >&2; \(endsAfter)")
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures == ["AccountSwitch 서버가 계속 꺼집니다(종료 코드 4). 프로그램을 다시 실행하세요."])
    #expect(trial.opened.count == 4)
    #expect(!trial.engine.runningOwn)
}

@MainActor @Test func theMenuChangesTheEngineAndTheChoiceStays() async throws {
    let trial = try Trial(rust: works)
    trial.engine.start()
    try await trial.until { trial.opened.count == 1 }
    try trial.engine.chooseEarlier(true)
    #expect(trial.chosen && trial.engine.isEarlierChosen)
    try await trial.until { trial.opened.count == 2 }
    try trial.engine.chooseEarlier(false)
    #expect(!trial.chosen)
    try await trial.until { trial.opened.count == 3 }
    #expect(trial.opened == ["Rust-token", "Node-token", "Rust-token"])
    #expect(trial.runs == ["Rust starts", "Rust ends", "Node starts", "Node ends", "Rust starts"])
    #expect(trial.log == "", "the user's own choice is no trouble")
}

@MainActor @Test func theFileAloneIsEnough() async throws {
    let trial = try Trial(rust: works)
    try Data().write(to: trial.folder.appendingPathComponent("use-earlier-engine"))
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.runs == ["Node starts"])
}

@MainActor @Test func aServerOfAnotherProgramStays() async throws {
    let trial = try Trial(rust: "echo 'AccountSwitch attached: http://127.0.0.1:1/#other'")
    trial.engine.start()
    try await trial.until { trial.opened == ["other"] && trial.runs.count == 2 }
    #expect(trial.engine.attached && !trial.engine.runningOwn)
    try trial.engine.chooseEarlier(true)
    // Longer than the end of a server may take to be noticed.
    try await Task.sleep(nanoseconds: 500_000_000)
    #expect(trial.chosen)
    #expect(trial.runs == ["Rust starts", "Rust ends"])
    #expect(trial.opened == ["other"])
}

@MainActor @Test func theOtherEngineWaitsForOneThatDoesNotEnd() async throws {
    let trial = try Trial(rust: "\(works); exec sleep 60", patience: 0.3)
    trial.engine.start()
    try await trial.until { trial.opened.count == 1 }
    let pid = try #require(Int32(trial.lines(of: "pid")[0]))
    try trial.engine.chooseEarlier(true)
    #expect(kill(pid, 0) == -1, "it is gone before the other one starts")
    try await trial.until { trial.opened.count == 2 }
    #expect(trial.opened.last == "Node-token")
}

@MainActor @Test(arguments: [silent, "\(silent); \(works)"])
func theNodeEngineTakesThePlaceOfOneThatGivesNoAddressInTime(rust: String) async throws {
    let trial = try Trial(rust: rust, limit: 0.3)
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.opened == ["Node-token"], "an address that comes too late is not taken")
    #expect(trial.failures.isEmpty)
    #expect(trial.runs == ["Rust starts", "Rust ends", "Node starts"])
    #expect(trial.log.contains("[shell] The Rust engine gave no address within 0.3 seconds"))
    #expect(trial.log.contains("before it gave its address. The Node engine runs in its place"))
}

@MainActor @Test func oneThatIgnoresItsClosedInputIsKilledWhileTheWindowGoesOn() async throws {
    let trial = try Trial(rust: "exec sleep 60", patience: 3, limit: 0.3)
    trial.engine.start()
    var (last, longest) = (Date(), 0.0)
    try await trial.until {
        (last, longest) = (Date(), max(longest, Date().timeIntervalSince(last)))
        return !trial.opened.isEmpty
    }
    #expect(trial.opened == ["Node-token"])
    #expect(trial.log.contains("within 0.3 seconds and was told to end: signal 9"))
    #expect(longest < 2, "the main thread waited for its end")
}

@MainActor @Test func quittingWhileItIsBeingEndedStartsNothing() async throws {
    let trial = try Trial(rust: "\(silent); echo > \"${0%/*}/closed\"; exec sleep 60", patience: 2, limit: 0.3)
    trial.engine.start()
    try await trial.until { FileManager.default.fileExists(atPath: trial.folder.appendingPathComponent("closed").path) }
    let pid = try #require(Int32(trial.lines(of: "pid")[0]))
    trial.engine.stop()
    #expect(kill(pid, 0) == -1)
    // Longer than the end of a server may take to be noticed.
    try await Task.sleep(nanoseconds: 500_000_000)
    #expect(trial.runs == ["Rust starts"])
    #expect(trial.opened.isEmpty && trial.log == "")
}

@MainActor @Test func anAddressInTimeQuittingAndTheMenuTakeTheLimitAway() async throws {
    let answers = try Trial(rust: works, limit: 1)
    let quits = try Trial(rust: silent, limit: 1)
    let changes = try Trial(rust: silent, limit: 1)
    for trial in [answers, quits, changes] { trial.engine.start() }
    try await answers.until { !answers.opened.isEmpty && !quits.runs.isEmpty && !changes.runs.isEmpty }
    quits.engine.stop()
    try changes.engine.chooseEarlier(true)
    try await Task.sleep(nanoseconds: 1_500_000_000)
    #expect(answers.runs == ["Rust starts"])
    #expect(quits.runs == ["Rust starts", "Rust ends"])
    #expect(changes.runs == ["Rust starts", "Rust ends", "Node starts"])
    #expect(changes.opened == ["Node-token"])
    for trial in [answers, quits, changes] { #expect(trial.log == "") }
}

@MainActor @Test func theNodeEngineHasNoLimit() async throws {
    let trial = try Trial(rust: nil, node: "sleep 1; \(works)", limit: 0.3)
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.runs == ["Node starts"])
    #expect(!trial.log.contains("within"))
}

@MainActor @Test func theOriginalLoginsAreRestoredByWhicheverEngineRuns() throws {
    let done = "echo \"AccountSwitch restored: none ($NAME $1)\""
    let option = "--restore-default-login"
    func restore(_ rust: String?) throws -> (ok: Bool, output: String) {
        let trial = try Trial(rust: rust, node: done)
        return withExtendedLifetime(trial) { trial.engine.restoreDefaultLogin() }
    }
    var result = try restore(done)
    #expect(result.ok && result.output.contains("Rust \(option)"))
    for rust in [nil, "kill -9 $$"] {
        result = try restore(rust)
        #expect(result.ok && result.output.contains("Node \(option)"))
    }
    // It ran and says what went wrong: the other one is not asked.
    result = try restore("echo no; exit 1")
    #expect(!result.ok && result.output == "no\n")
}
