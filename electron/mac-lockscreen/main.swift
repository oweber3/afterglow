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
    private typealias Show = @convention(c) (Int32, CFArray) -> Void
    private typealias Move = @convention(c) (Int32, Int32, CFArray, Int32) -> Void

    static func show(_ window: NSWindow, in previousSpace: Int32?) throws -> Int32 {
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
        let space = previousSpace ?? create(connection, 1, 0)
        guard space > 0 else { throw ProbeError.skyLight("SLSSpaceCreate", space) }

        try check(setLevel(connection, space, 400), "SLSSpaceSetAbsoluteLevel")
        // These calls do not provide reliable status values on macOS 27.
        show(connection, [space] as CFArray)
        move(connection, space, [window.windowNumber] as CFArray, 7)
        window.orderFrontRegardless()
        return space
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
    private let parent: pid_t?
    private var window: LyricsWindow?
    private var space: Int32?
    private var sawLock = false

    init(url: URL, parent: pid_t?) {
        self.url = url
        self.parent = parent
    }

    func checkSession() {
        if let parent, parent == 1 || getppid() != parent {
            window?.orderOut(nil)
            NSApp.terminate(nil)
            return
        }
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        let locked = session?["CGSSessionScreenIsLocked"] as? Bool == true
        if locked {
            sawLock = true
        } else {
            if sawLock {
                window?.orderOut(nil)
                NSApp.terminate(nil)
            }
            return
        }
        if CGDisplayIsAsleep(CGMainDisplayID()) != 0 {
            if let window, let webView = window.contentView as? WKWebView {
                window.orderOut(nil)
                webView.stopLoading()
                window.contentView = nil
                print("Lock screen probe: WebKit paused while display sleeps")
                fflush(stdout)
            }
        } else if !(window?.contentView is WKWebView) {
            do {
                try present()
            } catch {
                fputs("Lock screen probe: \(error)\n", stderr)
                exit(EXIT_FAILURE)
            }
        }
    }

    private func makeWindow() throws -> LyricsWindow {
        guard let screen = NSScreen.screens.first else { throw ProbeError.unavailable("Main display") }
        let frame = screen.frame
        let panel = NSRect(x: frame.minX + frame.width * 0.09,
                           y: frame.minY + frame.height * 0.22,
                           width: frame.width * 0.82, height: frame.height * 0.51)
        let window = LyricsWindow(contentRect: panel, styleMask: .borderless,
                                  backing: .buffered, defer: false)
        window.canBecomeVisibleWithoutLogin = true
        window.ignoresMouseEvents = true
        window.hasShadow = false
        window.collectionBehavior = [.stationary, .ignoresCycle]
        window.level = NSWindow.Level(rawValue: Int(Int32.max) - 2)
        return window
    }

    private func present() throws {
        let window = try self.window ?? makeWindow()
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        window.contentView = webView

        space = try LockScreenSpace.show(window, in: space)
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

let arguments = Array(CommandLine.arguments.dropFirst())
let watchParent = arguments.count == 2 && arguments[1] == "--watch-parent"
guard arguments.count == 1 || watchParent,
      let url = URL(string: arguments[0]),
      url.scheme == "http", url.host == "127.0.0.1", let port = url.port,
      (1...65535).contains(port), url.user == nil, url.password == nil,
      url.path.hasPrefix("/views/") else {
    fputs("Usage: afterglow-lockscreen http://127.0.0.1:<port>/views/<look>/\n", stderr)
    exit(EXIT_FAILURE)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
private let probe = Probe(url: url, parent: watchParent ? getppid() : nil)
let timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
    probe.checkSession()
}
print("Lock screen probe: waiting for a locked session (Ctrl+C to quit)")
fflush(stdout)
app.run()
timer.invalidate()
