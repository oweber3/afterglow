import Foundation
import Darwin
import CoreGraphics
import IOKit.graphics

typealias Plist = [String: Any]

let provider = "com.afterglow.dev.wallpaper.extension"
let choice = "0E4394B4-F0F6-4E79-BB15-7AA7F8BADD29"

func issue(_ message: String) -> NSError {
    NSError(domain: "AfterglowWallpaper", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

func decode(_ data: Data) throws -> Plist {
    guard let value = try PropertyListSerialization.propertyList(from: data, format: nil) as? Plist else {
        throw issue("macOS returned an unsupported wallpaper configuration.")
    }
    return value
}

func encode(_ value: Plist) throws -> Data {
    try PropertyListSerialization.data(fromPropertyList: value, format: .binary, options: 0)
}

func selection(_ node: Plist) -> String? {
    let content = node["Content"] as? Plist
    return (content?["Choices"] as? [Plist])?.first?["Provider"] as? String
}

// A Linked entry uses one wallpaper for desktop and lock. A Desktop entry
// can coexist with an Idle entry, which belongs to the user's screen saver.
func rewrite(_ tree: Plist, path: [String] = [], transform: ([String], Plist) -> Plist) -> Plist {
    var result = tree
    for (key, value) in tree {
        guard let child = value as? Plist else { continue }
        let next = path + [key]
        if (key == "Linked" || key == "Desktop") && selection(child) != nil {
            result[key] = transform(next, child)
        } else if key == "AllSpacesAndDisplays" || key == "SystemDefault" || key == "Displays" ||
                    key == "Spaces" || path.last == "Displays" || path.last == "Spaces" {
            result[key] = rewrite(child, path: next, transform: transform)
        }
    }
    return result
}

func restartAgent() throws {
    let process = Process()
    let output = Pipe()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    process.arguments = ["-x", "-u", String(getuid()), "WallpaperAgent"]
    process.standardOutput = output
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 || process.terminationStatus == 1 else {
        throw issue("Could not locate macOS WallpaperAgent.")
    }
    let result = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    for item in result.split(whereSeparator: \.isWhitespace) {
        if let pid = pid_t(item), pid > 1, kill(pid, SIGTERM) != 0 && errno != ESRCH {
            throw issue("Could not reload macOS WallpaperAgent.")
        }
    }
}

func activate(store: URL, journal: URL, video: URL, reload: Bool) throws {
    guard !FileManager.default.fileExists(atPath: journal.path) else {
        throw issue("An earlier lock screen session still needs to be stopped.")
    }
    let before = try Data(contentsOf: store)
    var previous: [Plist] = []
    let optionValues = try encode(["values": Plist()])
    let newContent: Plist = [
        "Choices": [["Provider": provider, "Configuration": Data(choice.utf8),
                     "Files": [["relative": video.absoluteString]]]],
        "EncodedOptionValues": optionValues, "Shuffle": "$null",
    ]
    let after = rewrite(try decode(before)) { path, existing in
        guard selection(existing) != provider else { return existing }
        previous.append(["path": path, "value": existing])
        var next = existing
        next["Content"] = newContent
        next["LastSet"] = Date()
        next["LastUse"] = Date()
        return next
    }
    guard !previous.isEmpty else { throw issue("This Mac has no supported wallpaper selection to replace.") }
    try encode(["previous": previous]).write(to: journal, options: .atomic)
    guard try Data(contentsOf: store) == before else {
        try FileManager.default.removeItem(at: journal)
        throw issue("Wallpaper changed while starting. Try Start again.")
    }
    try encode(after).write(to: store, options: .atomic)
    if reload { try restartAgent() }
}

func restore(store: URL, journal: URL, reload: Bool) throws {
    guard FileManager.default.fileExists(atPath: journal.path) else { return }
    let saved = try decode(Data(contentsOf: journal))
    guard let entries = saved["previous"] as? [Plist] else {
        throw issue("The saved wallpaper selection could not be read.")
    }
    let before = try Data(contentsOf: store)
    let state = try decode(before)
    var changed = false
    let after = rewrite(state) { path, existing in
        guard selection(existing) == provider,
              let entry = entries.first(where: { $0["path"] as? [String] == path }),
              let original = entry["value"] as? Plist else { return existing }
        changed = true
        return original
    }
    if changed {
        guard try Data(contentsOf: store) == before else { throw issue("Wallpaper changed while stopping. Try Stop again.") }
        try encode(after).write(to: store, options: .atomic)
    }
    // Retry a failed reload even if the previous call already restored the plist.
    if reload { try restartAgent() }
    try FileManager.default.removeItem(at: journal)
}

let args = Array(CommandLine.arguments.dropFirst())
do {
    if args.count == 2, args[0] == "native-size", let display = UInt32(args[1]) {
        let modes = CGDisplayCopyAllDisplayModes(display, nil) as? [CGDisplayMode]
        if let mode = modes?.first(where: { $0.ioFlags & UInt32(kDisplayModeNativeFlag) != 0 }) {
            let rotated = Int(CGDisplayRotation(display).rounded()) % 180 != 0
            let width = rotated ? mode.pixelHeight : mode.pixelWidth
            let height = rotated ? mode.pixelWidth : mode.pixelHeight
            print("{\"width\":\(width),\"height\":\(height)}")
        } else {
            print("null")
        }
        exit(0)
    }
    guard args.count >= 3 else { throw issue("Missing wallpaper control arguments.") }
    let store = URL(fileURLWithPath: args[1])
    let journal = URL(fileURLWithPath: args[2])
    let reload = !args.contains("--no-reload")
    switch args[0] {
    case "activate":
        guard args.count >= 4 else { throw issue("Missing the wallpaper placeholder.") }
        try activate(store: store, journal: journal, video: URL(fileURLWithPath: args[3]), reload: reload)
    case "restore": try restore(store: store, journal: journal, reload: reload)
    default: throw issue("Unknown wallpaper control action.")
    }
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(1)
}
