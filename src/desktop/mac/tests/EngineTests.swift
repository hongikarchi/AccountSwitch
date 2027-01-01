import Foundation
import Testing

@testable import AccountSwitch

// How the app server is started and given up (SPEC 2.7), with a shell script in its place: no real one
// is started here, so no login is ever seen. One test after the other (`npm run test:mac`): they share
// the main thread, and some hold it until an engine has ended.

/// Gives its address, and ends when its input closes.
private let works = "echo 'AccountSwitch launch: http://127.0.0.1:1/#token'; cat > /dev/null"
/// Never gives its address, and ends when its input closes.
private let silent = "cat > /dev/null"
private let endsAfter = "echo 'AccountSwitch launch: http://127.0.0.1:1/#token'; exit 4"
/// The second engine of version 0.3.53 and 0.3.54, and the file by which a person chose it.
private let earlier = (program: "AccountSwitch-setup", choice: "use-earlier-engine")

/// What the window shows when the engine is given up.
private func givenUp(_ first: String, _ why: String) -> String {
    """
    \(first)

    메뉴 막대 아이콘의 메뉴에서 '종료'를 누른 뒤 다시 실행하세요.
    그래도 같으면 아래 주소에서 새로 받아 설치하세요.
    계정과 키는 그대로 남습니다.

    https://github.com/hongikarchi/AccountSwitch/releases/latest

    (\(why))
    """
}
private func notStarted(_ why: String) -> String { givenUp("AccountSwitch를 시작하지 못했습니다.", why) }

@MainActor
private final class Trial {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("engines-\(UUID().uuidString)")
    let engine: Engine
    private(set) var opened: [String] = []
    private(set) var failures: [String] = []

    /// `script` is the engine; without one its file is missing. It writes down when it starts and when it
    /// ends. `leftover`: with what a version with two engines left.
    init(_ script: String?, leftover: Bool = false, patience: TimeInterval = 15, limit: TimeInterval = 30) throws {
        let folder = folder
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for (name, script) in [("engine", script), (earlier.program, leftover ? works : nil)] {
            guard let script else { continue }
            let text = """
                #!/bin/sh
                echo $$ > '\(folder.path)/pid'
                echo '\(name) starts' >> '\(folder.path)/runs'
                trap 'echo "\(name) ends" >> "\(folder.path)/runs"' EXIT
                \(script)
                """
            try Data(text.utf8).write(to: folder.appendingPathComponent(name))
            try FileManager.default.setAttributes(
                [.posixPermissions: 0o755], ofItemAtPath: folder.appendingPathComponent(name).path)
        }
        if leftover { try Data().write(to: folder.appendingPathComponent(earlier.choice)) }
        engine = Engine(
            program: folder.appendingPathComponent("engine"), data: folder,
            environment: { ["PATH": "/usr/bin:/bin"] }, patience: patience, addressLimit: limit)
        engine.opened = { [unowned self] in self.opened.append($0.fragment ?? "") }
        engine.failed = { [unowned self] in self.failures.append($0) }
    }

    deinit {
        engine.stop()
        try? FileManager.default.removeItem(at: folder)
    }

    var runs: [String] { lines(of: "runs") }
    var starts: Int { runs.filter { $0 == "engine starts" }.count }
    var log: String {
        let logs = folder.appendingPathComponent("logs").path
        let names = (try? FileManager.default.contentsOfDirectory(atPath: logs)) ?? []
        return names.flatMap { lines(of: "logs/\($0)") }.joined(separator: "\n")
    }

    func isThere(_ name: String) -> Bool {
        FileManager.default.fileExists(atPath: folder.appendingPathComponent(name).path)
    }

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

@MainActor @Test func itStartsAndHasEndedBeforeTheAppIsGone() async throws {
    let trial = try Trial(works)
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    #expect(trial.opened == ["token"])
    #expect(trial.engine.runningOwn)
    trial.engine.stop()
    #expect(trial.runs == ["engine starts", "engine ends"])
    #expect(!trial.engine.runningOwn)
    #expect(trial.log == "")
}

@MainActor @Test func whoHadChosenTheEarlierEngineGetsThisOne() async throws {
    let trial = try Trial(works, leftover: true)
    trial.engine.start()
    try await trial.until { !trial.opened.isEmpty }
    trial.engine.stop()
    #expect(trial.runs == ["engine starts", "engine ends"])
    #expect(trial.log == "")
    #expect(trial.isThere(earlier.choice), "the file of the user stays")

    let without = try Trial(nil, leftover: true)
    without.engine.start()
    try await without.until { !without.failures.isEmpty }
    #expect(!without.engine.restoreDefaultLogin().ok)
    #expect(without.runs.isEmpty, "nothing starts what is left of that one")
}

@MainActor @Test func withoutItsFileTheWindowSaysAtOnceWhatToDo() async throws {
    let trial = try Trial(nil)
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures.count == 1)
    let allButTheReason = String(notStarted("").dropLast())
    #expect(trial.failures[0].hasPrefix(allButTheReason))
    #expect(!trial.engine.runningOwn)
    #expect(trial.log.contains("[shell] The engine did not start: "))
    #expect(trial.log.contains(", before it gave its address."))
}

@MainActor @Test func aFileThatIsNoProgramIsLikeOneThatIsMissing() async throws {
    let trial = try Trial(works)
    try Data([1, 2, 3]).write(to: trial.folder.appendingPathComponent("engine"))
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures.count == 1 && trial.runs.isEmpty)
    #expect(trial.failures[0].hasPrefix("AccountSwitch를 시작하지 못했습니다.\n"))
}

@MainActor @Test func whenItSaysItselfWhyItDoesNotStartTheWindowShowsThat() async throws {
    let trial = try Trial("echo 'one'; echo '왜 안 되는지' >&2; exit 1")
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures == ["AccountSwitch 서버를 시작하지 못했습니다: 왜 안 되는지"])
    #expect(trial.runs == ["engine starts", "engine ends"])
    #expect(trial.log.contains("[shell] The engine ended by itself: exit code 1, before it gave its address."))
}

@MainActor @Test func otherwiseTheWindowSaysWhatToDo() async throws {
    let ends = [
        "exit 1": 1, "echo 'what a developer reads' >&2; exit 101": 101, "kill -9 $$": 9, "sleep 6 & exit 3": 3,
    ]
    for (script, code) in ends {
        let trial = try Trial(script)
        trial.engine.start()
        try await trial.until { !trial.failures.isEmpty }
        #expect(trial.failures == [notStarted("종료 코드 \(code)")])
        #expect(trial.opened.isEmpty)
        #expect(trial.starts == 1)
    }
}

@MainActor @Test func oneThatKeepsEndingIsStartedThreeTimesAgain() async throws {
    let trial = try Trial("echo 'an old line' >&2; \(endsAfter)")
    var restarts = 0
    trial.engine.restarting = { restarts += 1 }
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures == [givenUp("AccountSwitch가 자꾸 꺼집니다.", "종료 코드 4")])
    #expect(trial.opened == Array(repeating: "token", count: 4))
    #expect(restarts == 3)
    // Never two at once.
    #expect(trial.runs == (0..<4).flatMap { _ in ["engine starts", "engine ends"] })
    #expect(!trial.engine.runningOwn)
    #expect(trial.log.contains("exit code 4, after it gave its address."))
    #expect(!trial.log.contains("token"), "the address is a secret")
}

@MainActor @Test func oneThatDoesNotComeUpAgainIsGivenUpAtOnce() async throws {
    let trial = try Trial("if [ -e \"$0.ran\" ]; then exit 5; fi; echo > \"$0.ran\"; \(endsAfter)")
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures == [notStarted("종료 코드 5")])
    #expect(trial.starts == 2)
}

@MainActor @Test func aServerOfAnotherProgramStays() async throws {
    let trial = try Trial("echo 'AccountSwitch attached: http://127.0.0.1:1/#other'")
    trial.engine.start()
    try await trial.until { trial.opened == ["other"] && trial.runs.count == 2 }
    // Longer than the end of a server may take to be noticed.
    try await Task.sleep(nanoseconds: 500_000_000)
    #expect(trial.engine.attached && !trial.engine.runningOwn)
    #expect(trial.runs == ["engine starts", "engine ends"])
    #expect(trial.failures.isEmpty && trial.log == "")
}

@MainActor @Test func toStopWaitsForOneThatDoesNotEnd() async throws {
    let trial = try Trial("\(works); exec sleep 60", patience: 0.3)
    trial.engine.start()
    try await trial.until { trial.opened.count == 1 }
    let pid = try #require(Int32(trial.lines(of: "pid")[0]))
    trial.engine.stop()
    #expect(kill(pid, 0) == -1, "it is gone when the app goes on")
}

@MainActor @Test(arguments: [silent, "\(silent); \(works)"])
func oneThatGivesNoAddressInTimeIsToldToEndAndGivenUp(script: String) async throws {
    let trial = try Trial(script, limit: 0.3)
    trial.engine.start()
    try await trial.until { !trial.failures.isEmpty }
    #expect(trial.failures == [notStarted("0.3초 동안 답이 없음")])
    #expect(trial.opened.isEmpty, "an address that comes too late is not taken")
    #expect(trial.runs == ["engine starts", "engine ends"])
    #expect(trial.log.contains("[shell] The engine gave no address within 0.3 seconds and was told to end"))
    #expect(trial.log.contains(", before it gave its address."))
}

@MainActor @Test func oneThatIgnoresItsClosedInputIsKilledWhileTheWindowGoesOn() async throws {
    let trial = try Trial("exec sleep 60", patience: 3, limit: 0.3)
    trial.engine.start()
    var (last, longest) = (Date(), 0.0)
    try await trial.until {
        (last, longest) = (Date(), max(longest, Date().timeIntervalSince(last)))
        return !trial.failures.isEmpty
    }
    #expect(trial.failures == [notStarted("0.3초 동안 답이 없음")])
    #expect(trial.log.contains("within 0.3 seconds and was told to end: signal 9"))
    #expect(longest < 2, "the main thread waited for its end")
}

@MainActor @Test func quittingWhileItIsBeingEndedSaysNothing() async throws {
    let trial = try Trial("\(silent); echo > \"${0%/*}/closed\"; exec sleep 60", patience: 2, limit: 0.3)
    trial.engine.start()
    try await trial.until { trial.isThere("closed") }
    let pid = try #require(Int32(trial.lines(of: "pid")[0]))
    trial.engine.stop()
    #expect(kill(pid, 0) == -1)
    // Longer than the end of a server may take to be noticed.
    try await Task.sleep(nanoseconds: 500_000_000)
    #expect(trial.runs == ["engine starts"])
    #expect(trial.opened.isEmpty && trial.failures.isEmpty && trial.log == "")
}

@MainActor @Test func anAddressInTimeAndQuittingTakeTheLimitAway() async throws {
    let answers = try Trial(works, limit: 1)
    let quits = try Trial(silent, limit: 1)
    for trial in [answers, quits] { trial.engine.start() }
    try await answers.until { !answers.opened.isEmpty && !quits.runs.isEmpty }
    quits.engine.stop()
    try await Task.sleep(nanoseconds: 1_500_000_000)
    #expect(answers.runs == ["engine starts"])
    #expect(quits.runs == ["engine starts", "engine ends"])
    for trial in [answers, quits] { #expect(trial.failures.isEmpty && trial.log == "") }
}

@MainActor @Test func theOriginalLoginsAreRestoredByOneQuestion() throws {
    func restore(_ script: String?) throws -> (ok: Bool, output: String, asked: Int) {
        let trial = try Trial(script)
        let result = trial.engine.restoreDefaultLogin()
        return (result.ok, result.output, trial.starts)
    }
    let done = try restore("echo \"AccountSwitch restored: none ($1)\"")
    #expect(done.ok && done.output == "AccountSwitch restored: none (--restore-default-login)\n")
    let refused = try restore("echo no; exit 1")
    #expect(!refused.ok && refused.output == "no\n" && refused.asked == 1)
    let crashed = try restore("kill -9 $$")
    #expect(!crashed.ok && crashed.asked == 1)
    let missing = try restore(nil)
    #expect(!missing.ok && !missing.output.isEmpty)
}
