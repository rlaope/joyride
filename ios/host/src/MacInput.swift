// One pipe, one display, one session. Never ask macOS for access implicitly.
import ApplicationServices
import Foundation

struct Failure: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

func reply(_ value: [String: Any]) {
    guard var line = try? JSONSerialization.data(withJSONObject: value) else { exit(1) }
    line.append(10)
    FileHandle.standardOutput.write(line)
}

let display = CGMainDisplayID()
let bounds = CGDisplayBounds(display)

func preflight() throws {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count == 1,
          display == CGMainDisplayID(), bounds == CGDisplayBounds(display),
          bounds.origin == .zero, !bounds.isEmpty else {
        throw Failure("Mac control requires a single, unchanged display. Disconnect other displays and retry.")
    }
    var missing = [String]()
    if !AXIsProcessTrusted() || !CGPreflightPostEventAccess() { missing.append("Accessibility") }
    if !CGPreflightScreenCaptureAccess() { missing.append("Screen Recording") }
    if !missing.isEmpty {
        throw Failure("Enable " + missing.joined(separator: " and ") +
                      " for the launching app in System Settings → Privacy & Security, then restart it.")
    }
}

// Poll only physical Escape (synthetic Escape is posted to the session).
// During a gesture, also notice EOF from a stopped or crashed parent.
func checkStop() throws {
    if CGEventSource.keyState(.hidSystemState, key: 53) { throw Failure("Stopped by Escape") }
    var fd = pollfd(fd: STDIN_FILENO, events: 0, revents: 0)
    if poll(&fd, 1, 0) > 0 { throw Failure("Mac controller disconnected") }
}

func mouse(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton = .left) throws -> CGEvent {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button)
    else { throw Failure("Cannot create a mouse event") }
    event.flags = []
    return event
}

func key(_ code: CGKeyCode, flags: CGEventFlags = [], text: [UniChar]? = nil) throws {
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { throw Failure("Cannot create a keyboard event") }
    for event in [down, up] {
        event.flags = flags
        if let text { event.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
        event.post(tap: .cgSessionEventTap)
    }
}

// The shared kernel delivers a double tap as two left clicks at one point.
var previousClick: (at: TimeInterval, point: CGPoint)?

struct Command: Decodable {
    let op: String
    var points: [[Double]]?
    var ms: Int?
    var text: String?
    var code: CGKeyCode?
    var command: Bool?
    var option: Bool?
    var shift: Bool?
    var dx: Int32?
    var dy: Int32?

    func run() throws {
        try preflight()
        try checkStop()
        if op != "click" { previousClick = nil }
        switch op {
        case "key":
            guard let code else { throw Failure("Missing key") }
            var flags = CGEventFlags()
            if command == true { flags.insert(.maskCommand) }
            if option == true { flags.insert(.maskAlternate) }
            if shift == true { flags.insert(.maskShift) }
            try key(code, flags: flags)
        case "text":
            guard let text, !text.isEmpty else { throw Failure("Missing text") }
            // Quartz accepts up to 20 UTF-16 units per event. Keep pairs together.
            var chunk = [UniChar]()
            for scalar in text.unicodeScalars {
                if chunk.count + scalar.utf16.count > 20 {
                    try checkStop()
                    try key(0, text: chunk)
                    chunk.removeAll(keepingCapacity: true)
                }
                chunk.append(contentsOf: scalar.utf16)
            }
            try key(0, text: chunk)
        default:
            let path = try (points ?? []).map { pair -> CGPoint in
                guard pair.count == 2, pair[0] >= 0, pair[0] < bounds.width,
                      pair[1] >= 0, pair[1] < bounds.height else { throw Failure("Point outside display") }
                return CGPoint(x: pair[0], y: pair[1])
            }
            guard let start = path.first else { throw Failure("Missing pointer location") }
            switch op {
            case "move":
                try mouse(.mouseMoved, start).post(tap: .cgSessionEventTap)
            case "click", "right":
                let right = op == "right"
                let button: CGMouseButton = right ? .right : .left
                let down = try mouse(right ? .rightMouseDown : .leftMouseDown, start, button)
                let up = try mouse(right ? .rightMouseUp : .leftMouseUp, start, button)
                let now = ProcessInfo.processInfo.systemUptime
                let twice = previousClick.map { $0.point == start && now - $0.at <= 0.22 } ?? false
                previousClick = right || twice ? nil : (now, start)
                for event in [down, up] {
                    event.setIntegerValueField(.mouseEventClickState, value: twice ? 2 : 1)
                }
                down.post(tap: .cgSessionEventTap)
                up.post(tap: .cgSessionEventTap)
            case "scroll":
                guard let dx, let dy, let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel,
                        wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)
                else { throw Failure("Cannot create a scroll event") }
                event.location = start
                event.post(tap: .cgSessionEventTap)
            case "drag":
                guard let ms, (1...1000).contains(ms), path.count >= 2, (path.count - 1) * ms <= 10000
                else { throw Failure("Invalid drag duration") }
                // Keep a release ready, including on Escape and on parent exit.
                let up = try mouse(.leftMouseUp, start)
                try mouse(.leftMouseDown, start).post(tap: .cgSessionEventTap)
                defer { up.post(tap: .cgSessionEventTap) }
                let steps = (ms + 15) / 16
                for (a, b) in zip(path, path.dropFirst()) {
                    try preflight()
                    for i in 1...steps {
                        usleep(useconds_t(ms * 1000 / steps))
                        try checkStop()
                        let t = CGFloat(i) / CGFloat(steps)
                        let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
                        try mouse(.leftMouseDragged, p).post(tap: .cgSessionEventTap)
                        up.location = p
                    }
                }
            default: throw Failure("Unknown pointer action")
            }
        }
    }
}

func serve() throws {
    try preflight()
    reply(["width": bounds.width, "height": bounds.height])
    var buffer = Data()
    var bytes = [UInt8](repeating: 0, count: 8192)
    var nextCheck = Date()
    while true {
        try checkStop()
        if Date() >= nextCheck {
            try preflight()
            nextCheck = Date().addingTimeInterval(0.5)
        }
        var fd = pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0)
        let ready = poll(&fd, 1, 12)
        if ready == 0 { continue }
        guard ready > 0 else { return }
        let count = read(STDIN_FILENO, &bytes, bytes.count)
        guard count > 0 else { return }
        buffer.append(bytes, count: count)
        guard buffer.count <= 512 * 1024 else { throw Failure("Mac input too large") }
        while let newline = buffer.firstIndex(of: 10) {
            let command = try JSONDecoder().decode(Command.self, from: buffer[..<newline])
            buffer.removeSubrange(...newline)
            try command.run()
            reply(["ok": true])
        }
    }
}

do {
    try serve()
} catch {
    reply(["error": (error as? Failure)?.message ?? "Bad Mac input"])
    exit(1)
}
