import AppKit

/// The decisions around quitting, or changing the engine, during an install run (SPEC 3.4, 3.12),
/// free of any window.
enum QuitGuard {
    static let title = "설치가 아직 진행 중입니다."
    static let question = "지금 끝내면 설치가 중간에 멈출 수 있습니다. 그래도 끝낼까요?"
    static let stay = "아니요"
    static let quit = "끝내기"
    static let engineQuestion = "지금 엔진을 바꾸면 설치가 중간에 멈출 수 있습니다. 그래도 바꿀까요?"
    static let changeEngine = "바꾸기"

    /// The file the app server keeps while a run is active.
    static func markerFile(_ dataFolder: URL) -> URL {
        dataFolder.appendingPathComponent("setup-running")
    }

    /// A marker alone is not enough: with no server of ours running, quitting stops nothing. When
    /// macOS logs out, restarts or shuts down, nobody is asked. A stale marker costs one question
    /// and never blocks quitting.
    static func shouldAsk(markerExists: Bool, ownEngineRunning: Bool, systemQuit: Bool) -> Bool {
        markerExists && ownEngineRunning && !systemQuit
    }

    /// Whether the quit under way comes from macOS itself: log out, restart or shut down.
    static func systemQuit() -> Bool {
        guard let event = NSAppleEventManager.shared().currentAppleEvent,
              event.eventClass == kCoreEventClass, event.eventID == kAEQuitApplication,
              let reason = event.attributeDescriptor(forKeyword: kAEQuitReason)?.typeCodeValue
        else { return false }
        return [
            kAELogOut, kAEReallyLogOut, kAEShowRestartDialog, kAERestart, kAEShowShutdownDialog, kAEShutDown,
        ].contains(reason)
    }
}
