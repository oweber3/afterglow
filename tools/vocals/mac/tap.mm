// Short-lived, private Core Audio capture helper. No files, mixer changes or network.
#include "../../../native/macos/tap.h"

// PortAudio can retain an old default after a device change. Verify the output
// actually opened by our peer before we allow a tap to suppress the player.
static bool rendererReady(int fd, AudioObjectID speaker) {
    pid_t peer = 0;
    socklen_t size = sizeof(peer);
    if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &size) || peer <= 1) return false;
    for (auto object : objects(systemID, address(kAudioHardwarePropertyProcessObjectList))) {
        pid_t pid = 0;
        UInt32 playing = 0;
        if (readProperty(object, kAudioProcessPropertyPID, pid) && pid == peer &&
            readProperty(object, kAudioProcessPropertyIsRunningOutput, playing) && playing &&
            usesSpeaker(object, speaker)) return true;
    }
    return false;
}

static bool reply(int fd, char expected) {
    char value;
    return recv(fd, &value, 1, 0) == 1 && value == expected;
}

static char process(int fd, NSString* bundle) {
    AudioObjectID speaker = 0;
    if (!readProperty(systemID, kAudioHardwarePropertyDefaultOutputDevice, speaker) ||
        !speaker) return 'P';
    NSArray<NSNumber*>* ids = players(bundle, speaker);
    if (char error = testSignal(fd, ids)) return error; // unmuted tap destroyed here
    if (!sendAll(fd, "R", 1)) return 'C';
    // The output device may need time to open. This wait is still unmuted.
    pollfd ready{fd, POLLIN, 0};
    if (poll(&ready, 1, 5000) != 1 || !reply(fd, 'G') ||
        !sameOutput(speaker, bundle, ids)) return 'C';
    const auto until = Clock::now() + 500ms;
    while (!rendererReady(fd, speaker)) {
        if (Clock::now() >= until || poll(&ready, 1, 0) != 0) return 'C';
        usleep(20000);
    }

    // Bound the lifetime of a stuck helper even if a HAL call itself hangs.
    alarm(3);
    Tap live;
    if (char error = live.start(ids, true, active)) return error;
    const char tag = live.packet == 441 ? 'D' : 'H';
    auto last = Clock::now();
    auto nextCheck = last + 500ms;
    Stereo block[480];
    for (;;) {
        if (auto fault = active.fault.load()) return fault;
        const auto now = Clock::now();
        if (now - last > 500ms) return 'L';
        if (now >= nextCheck) {
            Float64 rate = 0;
            if (!sameOutput(speaker, bundle, ids) || !rendererReady(fd, speaker) ||
                !readProperty(live.device, kAudioDevicePropertyNominalSampleRate, rate) ||
                rate != live.packet * 100) return 'C';
            nextCheck = now + 500ms;
        }
        if (!active.ring.pop(block, live.packet)) {
            usleep(1000);
            continue;
        }
        if (!sendAll(fd, &tag, 1) || !sendAll(fd, block, live.packet * sizeof(Stereo)) ||
            !reply(fd, '+')) return 'L';
        last = Clock::now();
        alarm(3);
    }
}

int main(int argc, char** argv) {
    @autoreleasepool {
        if (argc != 3) return 2;
        NSString* bundle = [NSString stringWithUTF8String:argv[2]];
        if (![bundle isEqualToString:@"com.apple.Music"] &&
            ![bundle isEqualToString:@"com.spotify.client"]) return 2;
        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        addr.sun_len = sizeof(addr);
        if (strlcpy(addr.sun_path, argv[1], sizeof(addr.sun_path)) >= sizeof(addr.sun_path)) return 2;
        int fd = socket(AF_UNIX, SOCK_STREAM, 0);
        if (fd < 0 || connect(fd, (sockaddr*)&addr, sizeof(addr))) return 3;
        uid_t uid;
        gid_t gid;
        if (getpeereid(fd, &uid, &gid) || uid != getuid()) return 3;
        signal(SIGPIPE, SIG_IGN);
        signal(SIGALRM, SIG_DFL);
        timeval timeout{0, 500000};
        if (setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout)) ||
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout))) return 3;
        const char error = process(fd, bundle);
        alarm(0);
        sendAll(fd, &error, 1);
        close(fd);
        return 0;
    }
}
