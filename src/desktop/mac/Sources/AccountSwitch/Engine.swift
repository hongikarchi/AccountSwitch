import Foundation

/// The app server: a hidden child process (`--desktop`) that prints its launch address and stops when
/// its standard input closes. Which of the two engines it is, `EngineChoice` says. Everything here
/// happens on the main thread.
final class Engine {
    private let program: (EngineChoice.Kind) -> URL
    private let data: URL
    private let environment: () -> [String: String]
    /// How long a server may take to end.
    private let patience: TimeInterval
    /// How long the Rust engine may take to give its address.
    private let addressLimit: TimeInterval
    private var choice = EngineChoice(earlier: false)
    private var process: Process?
    private var input: Pipe?
    private(set) var url: URL?
    /// True when another server already used this data folder and we only show it.
    private(set) var attached = false
    /// A server this program started is running, so quitting would stop it.
    var runningOwn: Bool { !attached && (process?.isRunning ?? false) }
    /// The server gave its address.
    var opened: (URL) -> Void = { _ in }
    /// There is none for a moment: it ended by itself, or the engine is being changed.
    var restarting: () -> Void = {}
    /// Neither engine runs. The text says why.
    var failed: (String) -> Void = { _ in }

    init(
        program: @escaping (EngineChoice.Kind) -> URL = Paths.program,
        data: URL = Paths.data,
        environment: @escaping () -> [String: String] = Environment.forEngine,
        patience: TimeInterval = 15,
        addressLimit: TimeInterval = 30
    ) {
        self.program = program
        self.data = data
        self.environment = environment
        self.patience = patience
        self.addressLimit = addressLimit
    }

    /// The user wants the Node engine while this file is there. The Windows program knows the same one.
    private var earlierFile: URL { data.appendingPathComponent("use-earlier-engine") }
    var isEarlierChosen: Bool { FileManager.default.fileExists(atPath: earlierFile.path) }

    /// Writes the user's choice down and changes the engine at once. What went wrong before is
    /// forgotten: to take the choice back tries the Rust engine again. A server of another program
    /// stays as it is.
    func chooseEarlier(_ earlier: Bool) throws {
        if earlier {
            try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
            try Data().write(to: earlierFile)
        } else {
            try FileManager.default.removeItem(at: earlierFile)
        }
        guard !attached else { return }
        restarting()
        stop()
        choice = EngineChoice(earlier: earlier)
        start()
    }

    /// Starts the server; `opened` or `failed` follows.
    func start() {
        if choice.engine == .rust && isEarlierChosen { choice = EngineChoice(earlier: true) }
        attached = false
        let process = Process()
        process.executableURL = program(choice.engine)
        process.arguments = ["--desktop"]
        process.environment = environment()
        let input = Pipe(), output = Pipe(), errors = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = errors

        var lastError: String?
        // It gave no address in time and was told to end: one that comes now is not taken any more.
        var late = false
        let streams = DispatchGroup()
        eachLine(of: output, streams) { [weak self] line in
            guard let self, self.process === process, !late else { return }
            for (prefix, attached) in [("AccountSwitch launch: ", false), ("AccountSwitch attached: ", true)]
            where line.hasPrefix(prefix) {
                guard let url = URL(string: String(line.dropFirst(prefix.count))), url.host == "127.0.0.1"
                else { continue }
                self.url = url
                self.attached = attached
                self.opened(url)
            }
        }
        eachLine(of: errors, streams) { [weak self] line in
            lastError = line
            self?.log(line)
        }
        process.terminationHandler = { finished in
            // Its last lines can still be on their way: "attached", or why it ended. No longer than
            // this: a program that it started can hold its error output open.
            _ = streams.wait(timeout: .now() + 2)
            DispatchQueue.main.async { [weak self] in
                // One that `stop` ended is not looked at any more, and one that only pointed to another
                // server ended by design.
                guard let self, self.process === finished, !self.attached else { return }
                self.process = nil
                let code = finished.terminationStatus
                let signal = finished.terminationReason == .uncaughtSignal
                // Once it ran, its last line can be old and about something else.
                let why = self.url == nil ? lastError : nil
                let limit = String(format: "%g", self.addressLimit)
                let how = late ? "gave no address within \(limit) seconds and was told to end" : "ended by itself"
                self.goOn("\(how): \(signal ? "signal" : "exit code") \(code)", why ?? "종료 코드 \(code)")
            }
        }
        do {
            try process.run()
        } catch {
            return goOn("did not start: \(error.localizedDescription)", error.localizedDescription)
        }
        self.process = process
        self.input = input
        guard choice.engine == .rust else { return }
        // This clock stands still while the computer sleeps. Nothing waits here: that the engine is
        // gone arrives above, as every end does.
        DispatchQueue.main.asyncAfter(deadline: .now() + addressLimit) { [weak self] in
            guard let self, self.process === process, process.isRunning, self.url == nil else { return }
            late = true
            try? input.fileHandleForWriting.close()
            DispatchQueue.main.asyncAfter(deadline: .now() + self.patience) {
                if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            }
        }
    }

    /// The server ended by itself, or did not start: the choice says what comes now.
    private func goOn(_ what: String, _ shown: String) {
        let (before, answered) = (choice.engine, url != nil)
        url = nil
        let next = choice.next(answered: answered)
        let change = next == nil || next == before ? "" : " The Node engine runs in its place until the app is opened again."
        log("[shell] The \(before.rawValue) engine \(what), \(answered ? "after" : "before") it gave its address.\(change)")
        guard next != nil else {
            return failed(
                answered
                    ? "AccountSwitch 서버가 계속 꺼집니다(\(shown)). 프로그램을 다시 실행하세요."
                    : "AccountSwitch 서버를 시작하지 못했습니다: \(shown)")
        }
        restarting()
        start()
    }

    /// Closes the server's input so it ends its sign-in processes cleanly, and kills it when it is
    /// still there after 15 s. Comes back only when it is gone: two servers must never renew the same
    /// login.
    func stop() {
        guard let process else { return }
        self.process = nil
        url = nil
        try? input?.fileHandleForWriting.close()
        let deadline = Date().addingTimeInterval(patience)
        while process.isRunning {
            if Date() > deadline { kill(process.processIdentifier, SIGKILL) }
            Thread.sleep(forTimeInterval: 0.05)
        }
    }

    /// Puts each service's original login back (the server must not be running). As at a start, the Node
    /// engine does it when the Rust one cannot be started or the system ends it.
    func restoreDefaultLogin() -> (ok: Bool, output: String) {
        var result = (ok: false, output: "")
        for kind in choice.engine == .rust ? [EngineChoice.Kind.rust, .node] : [.node] {
            let process = Process()
            process.executableURL = program(kind)
            process.arguments = ["--restore-default-login"]
            process.environment = environment()
            let output = Pipe()
            process.standardOutput = output
            process.standardError = output
            do { try process.run() } catch {
                result.output = error.localizedDescription
                continue
            }
            let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            process.waitUntilExit()
            result = (process.terminationStatus == 0, text)
            if process.terminationReason == .exit { break }
        }
        return result
    }

    /// What the server prints on its error output (crash traces), and how it ended, go to
    /// logs/engine-stderr-YYYY-MM-DD.log.
    private func log(_ text: String) {
        let folder = data.appendingPathComponent("logs")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let day = ISO8601DateFormatter.string(from: Date(), timeZone: .current, formatOptions: [.withFullDate])
        let file = folder.appendingPathComponent("engine-stderr-\(day).log")
        let line = Data((ISO8601DateFormatter().string(from: Date()) + " " + text + "\n").utf8)
        if let handle = try? FileHandle(forWritingTo: file) {
            handle.seekToEndOfFile()
            handle.write(line)
            try? handle.close()
        } else {
            try? line.write(to: file)
        }
    }
}

/// Hands over each line on the main thread, and leaves the group when the stream ends.
private func eachLine(of pipe: Pipe, _ group: DispatchGroup, _ take: @escaping (String) -> Void) {
    group.enter()
    var rest = Data()
    pipe.fileHandleForReading.readabilityHandler = { handle in
        let data = handle.availableData
        rest += data
        var lines = rest.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: false)
        rest = data.isEmpty ? Data() : Data(lines.removeLast())
        for line in lines where !line.isEmpty {
            let text = String(decoding: line, as: UTF8.self)
            DispatchQueue.main.async { take(text) }
        }
        if data.isEmpty {
            handle.readabilityHandler = nil
            group.leave()
        }
    }
}
