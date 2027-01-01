import Foundation

/// The app server: a hidden child process (`--desktop`) that prints its launch address and stops when
/// its standard input closes. When it is started again and when it is given up: SPEC 2.7. Everything
/// here happens on the main thread.
final class Engine {
    private static let restarts = 3
    private static let downloadPage = "https://github.com/hongikarchi/AccountSwitch/releases/latest"

    private let program: URL
    private let data: URL
    private let environment: () -> [String: String]
    /// How long a server may take to end.
    private let patience: TimeInterval
    /// How long it may take to give its address.
    private let addressLimit: TimeInterval
    private var restarted = 0
    private var process: Process?
    private var input: Pipe?
    private(set) var url: URL?
    /// True when another server already used this data folder and we only show it.
    private(set) var attached = false
    /// A server this program started is running, so quitting would stop it.
    var runningOwn: Bool { !attached && (process?.isRunning ?? false) }
    /// The server gave its address.
    var opened: (URL) -> Void = { _ in }
    /// There is none for a moment: it ended by itself and is started again.
    var restarting: () -> Void = {}
    /// None runs any more. The text says why, and what to do.
    var failed: (String) -> Void = { _ in }

    init(
        program: URL = Paths.engine,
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

    /// Starts the server; `opened` or `failed` follows.
    func start() {
        attached = false
        let process = Process()
        process.executableURL = program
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
                let limit = String(format: "%g", self.addressLimit)
                let how = late ? "gave no address within \(limit) seconds and was told to end" : "ended by itself"
                self.goOn(
                    "\(how): \(signal ? "signal" : "exit code") \(code)",
                    late ? "\(limit)초 동안 답이 없음" : "종료 코드 \(code)",
                    refusal: late || signal || code != 1 ? nil : lastError)
            }
        }
        do {
            try process.run()
        } catch {
            return goOn("did not start: \(error.localizedDescription)", error.localizedDescription)
        }
        self.process = process
        self.input = input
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

    /// The server ended by itself, or did not start: it is started again, or given up. `refusal` is its
    /// own word why it does not start (exit code 1), such as a list of accounts that is damaged: that says
    /// what to do, and a new install would not help.
    private func goOn(_ what: String, _ why: String, refusal: String? = nil) {
        let answered = url != nil
        url = nil
        log("[shell] The engine \(what), \(answered ? "after" : "before") it gave its address.")
        if answered && restarted < Engine.restarts {
            restarted += 1
            restarting()
            start()
        } else if let refusal, !answered {
            failed("AccountSwitch 서버를 시작하지 못했습니다: \(refusal)")
        } else {
            failed(
                """
                \(answered ? "AccountSwitch가 자꾸 꺼집니다." : "AccountSwitch를 시작하지 못했습니다.")

                메뉴 막대 아이콘의 메뉴에서 '종료'를 누른 뒤 다시 실행하세요.
                그래도 같으면 아래 주소에서 새로 받아 설치하세요.
                계정과 키는 그대로 남습니다.

                \(Engine.downloadPage)

                (\(why))
                """)
        }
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

    /// Puts each service's original login back (the server must not be running).
    func restoreDefaultLogin() -> (ok: Bool, output: String) {
        let process = Process()
        process.executableURL = program
        process.arguments = ["--restore-default-login"]
        process.environment = environment()
        let output = Pipe()
        process.standardOutput = output
        process.standardError = output
        do { try process.run() } catch { return (false, error.localizedDescription) }
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        return (process.terminationStatus == 0, text)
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
