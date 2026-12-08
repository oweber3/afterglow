import AppKit
import WebKit

private enum ProbeError: Error, CustomStringConvertible {
    case unavailable(String)
    case skyLight(String, Int32)

    var description: String {
        switch self {
        case let .unavailable(name): return "\(name) is unavailable"
        case let .skyLight(call, status): return "\(call) returned \(status)"
        }
    }
}

private struct LockScreenSpace {
    // The Space creation and window placement sequence comes from
    // https://github.com/Lakr233/SkyLightWindow (MIT).
    private typealias Connection = @convention(c) () -> Int32
    private typealias SpaceCall = @convention(c) (Int32, Int32, Int32) -> Int32
    private typealias Show = @convention(c) (Int32, CFArray) -> Int32
    private typealias Move = @convention(c) (Int32, Int32, CFArray, Int32) -> Int32

    static func show(_ window: NSWindow) throws {
        let path = "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/SkyLight"
        guard let framework = dlopen(path, RTLD_NOW | RTLD_LOCAL) else {
            throw ProbeError.unavailable("SkyLight")
        }
        defer { dlclose(framework) }

        func symbol<T>(_ name: String, as type: T.Type) throws -> T {
            guard let address = dlsym(framework, name) else {
                throw ProbeError.unavailable(name)
            }
            return unsafeBitCast(address, to: type)
        }

        let connection = try symbol("SLSMainConnectionID", as: Connection.self)()
        let create = try symbol("SLSSpaceCreate", as: SpaceCall.self)
        let setLevel = try symbol("SLSSpaceSetAbsoluteLevel", as: SpaceCall.self)
        let show = try symbol("SLSShowSpaces", as: Show.self)
        let move = try symbol("SLSSpaceAddWindowsAndRemoveFromSpaces", as: Move.self)
        let space = create(connection, 1, 0)
        guard space > 0 else { throw ProbeError.skyLight("SLSSpaceCreate", space) }

        try check(setLevel(connection, space, 400), "SLSSpaceSetAbsoluteLevel")
        try check(show(connection, [space] as CFArray), "SLSShowSpaces")
        try check(move(connection, space, [window.windowNumber] as CFArray, 7),
                  "SLSSpaceAddWindowsAndRemoveFromSpaces")
        window.orderFrontRegardless()
    }

    private static func check(_ status: Int32, _ call: String) throws {
        guard status == 0 else { throw ProbeError.skyLight(call, status) }
    }
}

private final class LyricsWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class Probe: NSObject, WKNavigationDelegate {
    private let url: URL
    private var window: LyricsWindow?

    init(url: URL) {
        self.url = url
    }

    func checkSession() {
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        let locked = session?["CGSSessionScreenIsLocked"] as? Bool == true
        if locked && window == nil {
            do {
                try present()
            } catch {
                fputs("Lock screen probe: \(error)\n", stderr)
                exit(EXIT_FAILURE)
            }
        } else if !locked, let window {
            window.orderOut(nil)
            NSApp.terminate(nil)
        }
    }

    private func present() throws {
        guard let screen = NSScreen.main else { throw ProbeError.unavailable("Main display") }
        let frame = screen.frame
        let panel = NSRect(x: frame.minX + frame.width * 0.17,
                           y: frame.minY + frame.height * 0.28,
                           width: frame.width * 0.66, height: frame.height * 0.40)
        let window = LyricsWindow(contentRect: panel, styleMask: .borderless,
                                  backing: .buffered, defer: false)
        window.canBecomeVisibleWithoutLogin = true
        window.ignoresMouseEvents = true
        window.hasShadow = false
        window.collectionBehavior = [.stationary, .ignoresCycle]
        window.level = NSWindow.Level(rawValue: Int(Int32.max) - 2)

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        window.contentView = webView

        try LockScreenSpace.show(window)
        self.window = window
        webView.load(URLRequest(url: url))
        print("Lock screen probe: window placed in SkyLight Space")
        fflush(stdout)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let target = action.request.url, target.scheme == url.scheme,
              target.host == url.host, target.port == url.port else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        print("Lock screen probe: WebKit finished loading")
        fflush(stdout)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        fputs("Lock screen probe: WebKit load failed: \(error.localizedDescription)\n", stderr)
    }
}

guard CommandLine.arguments.count == 2, let url = URL(string: CommandLine.arguments[1]),
      url.scheme == "http", url.host == "127.0.0.1", let port = url.port,
      (1...65535).contains(port), url.user == nil, url.password == nil,
      url.path.hasPrefix("/views/") else {
    fputs("Usage: afterglow-lockscreen http://127.0.0.1:<port>/views/<look>/\n", stderr)
    exit(EXIT_FAILURE)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
private let probe = Probe(url: url)
let timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
    probe.checkSession()
}
print("Lock screen probe: waiting for a locked session (Ctrl+C to quit)")
fflush(stdout)
app.run()
timer.invalidate()
