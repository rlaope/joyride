// Native, local monitor. The pointer is a click-through view; it never issues input.
import AppKit

let app = NSApplication.shared
let mac = CommandLine.arguments[2] == "Mac"
let display = NSScreen.screens[0]
let assets = CommandLine.arguments[1]

func reply(_ text: String) {
    FileHandle.standardOutput.write(Data((text + "\n").utf8))
}

class Monitor: NSObject, NSWindowDelegate {
    let panel: NSWindow
    let canvas = NSImageView()
    let cursor = NSImageView()
    let status = NSTextField(labelWithString: "Starting…")
    let transcript = NSTextView()
    let action = NSButton()
    let stop = NSButton()
    let pictures = ["peek", "peek-moving", "peek-click"].map { NSImage(contentsOfFile: assets + $0 + ".png")! }
    var position = CGPoint(x: 0.46, y: 0.67)
    var hasPointer = false
    var arrival: Timer?
    var overlay: NSWindow?
    var running = false

    override init() {
        let h: CGFloat = mac ? 0 : min(675, display.visibleFrame.height - 285)
        let width: CGFloat = 376
        let rect = NSRect(x: 0, y: 0, width: width, height: 214 + h)
        panel = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable],
                         backing: .buffered, defer: false)
        super.init()
        panel.title = mac ? "OGDive  /  This Mac" : "OGDive  /  iPhone"
        panel.isReleasedWhenClosed = false
        panel.delegate = self
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.backgroundColor = NSColor(srgbRed: 0.045, green: 0.076, blue: 0.13, alpha: 1)
        let root = panel.contentView!
        if !mac {
            canvas.frame = NSRect(x: 0, y: 202, width: width, height: h)
            canvas.imageScaling = .scaleProportionallyUpOrDown
            root.addSubview(canvas)
            root.addSubview(cursor)
        }
        cursor.imageScaling = .scaleProportionallyUpOrDown
        cursor.image = pictures[0]
        cursor.isHidden = true
        status.font = .systemFont(ofSize: 13, weight: .semibold)
        status.textColor = .systemTeal
        status.frame = NSRect(x: 20, y: 166, width: width - 40, height: 20)
        root.addSubview(status)
        let scroll = NSScrollView(frame: NSRect(x: 16, y: 102, width: width - 32, height: 60))
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        transcript.frame = scroll.bounds
        transcript.isEditable = false
        transcript.drawsBackground = false
        transcript.font = .systemFont(ofSize: 17, weight: .medium)
        transcript.textColor = .white
        transcript.textContainer?.widthTracksTextView = true
        scroll.documentView = transcript
        root.addSubview(scroll)
        let info = NSTextField(wrappingLabelWithString: mac
            ? "Start shares this entire display with OpenAI and allows mouse and keyboard control. Esc stops the session."
            : "Start shares the iPhone screen with OpenAI and allows taps, swipes and typing.")
        info.textColor = .secondaryLabelColor
        info.font = .systemFont(ofSize: 12)
        info.frame = NSRect(x: 20, y: 55, width: width - 40, height: 42)
        root.addSubview(info)
        for (button, title, x) in [(stop, "Cancel", 14), (action, mac ? "Start on Mac" : "Start on iPhone", 190)] {
            button.title = title
            button.frame = NSRect(x: x, y: 14, width: 172, height: 36)
            button.bezelStyle = .rounded
            button.controlSize = .large
            button.target = self
            button.action = button === stop ? #selector(cancel) : #selector(accept)
            root.addSubview(button)
        }
        action.bezelColor = .systemBlue
        action.isEnabled = false
        stop.keyEquivalent = "\u{1b}"
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        app.activate(ignoringOtherApps: true)
    }

    @objc func accept() {
        guard action.isEnabled else { return }
        action.isEnabled = false
        reply("start")
    }
    @objc func cancel() { reply("stop"); app.terminate(nil) }
    func windowWillClose(_ notification: Notification) { cancel() }

    func begin() {
        running = true
        status.stringValue = "Connecting…"
        action.isHidden = true
        stop.title = "Stop"
        if mac {
            panel.orderOut(nil)
            let window = NSWindow(contentRect: display.frame, styleMask: .borderless,
                                  backing: .buffered, defer: false)
            window.backgroundColor = .clear
            window.isOpaque = false
            window.ignoresMouseEvents = true
            window.hasShadow = false
            window.level = .statusBar
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
            let badge = NSTextField(labelWithString: "   OGDive   •   Esc to stop   ")
            badge.font = .systemFont(ofSize: 12, weight: .semibold)
            badge.textColor = .white
            badge.drawsBackground = true
            badge.backgroundColor = NSColor.systemBlue
            badge.sizeToFit()
            badge.setFrameOrigin(NSPoint(x: display.frame.midX - badge.frame.width / 2, y: 4))
            window.contentView!.addSubview(badge)
            window.contentView!.addSubview(cursor)
            overlay = window
            window.orderFrontRegardless()
            app.deactivate()
        }
    }

    // The tip is at (24,54) in a 144x180 sprite, measured from its top left.
    func place(_ animated: Bool) {
        var area = display.frame
        if !mac {
            guard let size = canvas.image?.size, size.width > 0, size.height > 0 else { return }
            let scale = min(canvas.frame.width / size.width, canvas.frame.height / size.height)
            let w = size.width * scale, h = size.height * scale
            area = NSRect(x: canvas.frame.midX - w / 2, y: canvas.frame.midY - h / 2, width: w, height: h)
        }
        let scale = mac ? 0.30 : min(0.38, area.width / 900)
        let frame = NSRect(x: area.minX + area.width * position.x - 24 * scale,
                           y: area.maxY - area.height * position.y - 126 * scale,
                           width: 144 * scale, height: 180 * scale)
        cursor.isHidden = false
        if animated {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.105
                context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                cursor.animator().frame = frame
            }
        } else { cursor.frame = frame }
    }

    func receive(_ item: [String:Any]) {
        if let encoded = item["jpeg"] as? String, let bytes = Data(base64Encoded: encoded),
           let image = NSImage(data: bytes) {
            let resize = image.size != canvas.image?.size
            canvas.image = image
            if resize && hasPointer { place(false) }
        }
        if let text = item["text"] as? String { transcript.string = text }
        if let state = item["status"] as? String { status.stringValue = state }
        if let task = item["confirm"] as? String, !running {
            status.stringValue = "Review before starting"
            transcript.string = task
            action.isEnabled = true
        }
        if item["running"] as? Bool == true { begin() }
        if let x = item["x"] as? Double, let y = item["y"] as? Double, running {
            let press = item["press"] as? Bool == true
            let move = hasPointer && abs(x - position.x) + abs(y - position.y) > 0.003
            hasPointer = true
            position = CGPoint(x: x, y: y)
            place(move)
            cursor.image = pictures[press ? 2 : 1]
            arrival?.invalidate()
            arrival = Timer.scheduledTimer(withTimeInterval: press ? 0.28 : 0.13, repeats: false) { [weak self] _ in
                guard let self else { return }
                self.cursor.image = self.pictures[0]
            }
        }
    }
}

app.setActivationPolicy(.accessory)
let monitor = Monitor()
DispatchQueue.global().async {
    while let line = readLine() {
        guard let obj = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String:Any] else { continue }
        DispatchQueue.main.sync { monitor.receive(obj) }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
