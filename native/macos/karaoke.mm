// Launched as its own app only when the user enables Karaoke.
#include "isolation.h"
#include "tap.h"
#include <CoreAudio/HostTime.h>
#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <iterator>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>

namespace {
constexpr unsigned maxPacket = 480;
constexpr auto heartbeatLimit = 650ms;
constexpr auto music = @"com.apple.Music";
// How loud the singer is arrives as one byte, 0x80 | level (0..100).
constexpr unsigned char levelFlag = 0x80, levelMax = 100;
// A level change is faded over this long, so it does not click.
constexpr double levelRampSeconds = .03;

int sessionLock() {
    char path[PATH_MAX];
    const size_t size = confstr(_CS_DARWIN_USER_TEMP_DIR, path, sizeof(path));
    if (!size || size > sizeof(path) ||
        strlcat(path, "afterglow-karaoke.lock", sizeof(path)) >= sizeof(path)) return -1;
    const int fd = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return -1;
    struct stat info{};
    if (!fstat(fd, &info) && S_ISREG(info.st_mode) && info.st_uid == getuid() &&
        !flock(fd, LOCK_EX | LOCK_NB)) return fd;
    close(fd);
    return -1;
}

struct Output {
    AudioUnit unit = nullptr;
    bool initialized = false, running = false;
    AudioRing ring;
    std::atomic<bool> pulling{false};
    std::atomic<bool> ready{false};
    std::atomic<uint32_t> underruns{0};
    std::atomic<uint64_t> firstHostTime{0};
    std::atomic<bool> rendered{false};
    Stereo buffer[4096];

    ~Output() {
        if (running) AudioOutputUnitStop(unit);
        if (initialized) AudioUnitUninitialize(unit);
        if (unit) AudioComponentInstanceDispose(unit);
    }

    static OSStatus pull(void* ctx, AudioUnitRenderActionFlags* flags, const AudioTimeStamp* time,
                         UInt32, UInt32 frames, AudioBufferList* out) {
        auto& self = *static_cast<Output*>(ctx);
        if (out->mNumberBuffers != 1 || frames > std::size(self.buffer)) return kAudio_ParamError;
        auto& dest = out->mBuffers[0];
        if (!dest.mData) dest.mData = self.buffer;
        else if (dest.mDataByteSize < frames * sizeof(Stereo)) return kAudio_ParamError;
        dest.mDataByteSize = frames * sizeof(Stereo);
        self.pulling.store(true, std::memory_order_release);
        auto data = static_cast<Stereo*>(dest.mData);
        if (!self.ready.load(std::memory_order_acquire) || !self.ring.pop(data, frames)) {
            std::memset(data, 0, dest.mDataByteSize);
            *flags |= kAudioUnitRenderAction_OutputIsSilence;
            if (self.ready.load(std::memory_order_relaxed)) self.underruns++;
        } else if (!self.rendered.load(std::memory_order_relaxed)) {
            if (time && (time->mFlags & kAudioTimeStampHostTimeValid))
                self.firstHostTime.store(time->mHostTime, std::memory_order_relaxed);
            self.rendered.store(true, std::memory_order_release);
        }
        return noErr;
    }

    bool uses(AudioObjectID speaker) const {
        AudioObjectID current = 0;
        UInt32 size = sizeof(current);
        return !AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice,
                                      kAudioUnitScope_Global, 0, &current, &size) && current == speaker;
    }

    bool start(AudioObjectID speaker, Float64 rate) {
        // Bind the renderer to this session's device. The system default can
        // change later without dragging the old processed queue to a new route.
        AudioComponentDescription desc{kAudioUnitType_Output, kAudioUnitSubType_HALOutput,
                                       kAudioUnitManufacturer_Apple, 0, 0};
        AudioComponent component = AudioComponentFindNext(nullptr, &desc);
        if (!component || AudioComponentInstanceNew(component, &unit)) return false;
        AudioStreamBasicDescription format{rate, kAudioFormatLinearPCM, kAudioFormatFlagsNativeFloatPacked,
                                           sizeof(Stereo), 1, sizeof(Stereo), 2, 32, 0};
        AURenderCallbackStruct callback{pull, this};
        if (AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global,
                                 0, &speaker, sizeof(speaker)) ||
            AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input,
                                 0, &format, sizeof(format)) ||
            AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input,
                                 0, &callback, sizeof(callback)) || AudioUnitInitialize(unit)) return false;
        initialized = true;
        if (AudioOutputUnitStart(unit)) return false;
        running = true;
        return uses(speaker);
    }
};

struct Separator {
    void* unit = nullptr;
    double latency = 0;
    UInt32 delay = 0, next = 0;
    std::vector<Stereo> dry;
    // The share of the voice taken out: 1 - level / 100.
    float removal = 1, target = 1, step = 0;
    float rampSamples = 1;
    bool processed = false;
    ~Separator() { vocal_isolation_close(unit); }

    bool open(double rate) {
        int highQuality = 0;
        const char* operation = nullptr;
        if (vocal_isolation_open_at_rate(rate, true, 100, &unit, &latency, &highQuality, &operation))
            return false;
        if (latency <= 0 || latency > 1) return false;
        delay = std::lround(rate * latency);
        rampSamples = std::max(1.f, static_cast<float>(rate * levelRampSeconds));
        dry.resize(delay);
        return delay > 0;
    }

    // Before the first block the level applies at once; after that it is faded in.
    // It only scales what is subtracted, so the delay never changes.
    void setLevel(unsigned level) {
        const float next = 1.f - static_cast<float>(level) / levelMax;
        if (next == target) return;
        target = next;
        if (!processed) removal = target;
        step = (target - removal) / rampSamples;
    }

    bool process(Stereo* block, UInt32 frames) {
        float input[2 * maxPacket], voice[2 * maxPacket];
        for (UInt32 i = 0; i < frames; ++i) {
            if (!std::isfinite(block[i].left) || !std::isfinite(block[i].right)) return false;
            input[i] = block[i].left;
            input[frames + i] = block[i].right;
        }
        if (vocal_isolation_render(unit, input, voice)) return false;
        for (UInt32 i = 0; i < frames; ++i) {
            if (!std::isfinite(voice[i]) || !std::isfinite(voice[frames + i])) return false;
            const Stereo sample = dry[next];
            dry[next] = block[i];
            next = (next + 1) % delay;
            if (removal != target) {
                removal += step;
                if (step > 0 ? removal >= target : removal <= target) removal = target;
            }
            block[i] = {std::clamp(sample.left - removal * voice[i], -1.f, 1.f),
                        std::clamp(sample.right - removal * voice[frames + i], -1.f, 1.f)};
        }
        processed = true;
        return true;
    }
};

bool receive(int fd, char expected, int timeout) {
    pollfd socket{fd, POLLIN, 0};
    const auto result = poll(&socket, 1, timeout);
    char code;
    return result == 1 && recv(fd, &code, 1, 0) == 1 && code == expected;
}

char stream(int fd, Tap& tap, Output& out, Separator& separator, AudioObjectID speaker,
            NSArray<NSNumber*>* ids) {
    constexpr UInt32 primePackets = 4;
    const UInt32 frames = tap.packet;
    const double rate = frames * 100;
    Stereo block[maxPacket];
    UInt32 queued = 0, silence = 0;
    bool reported = false;
    const auto startedAt = Clock::now();
    auto now = startedAt, lastAudio = startedAt, lastBeat = startedAt;
    auto nextCheck = now + 100ms;
    for (;;) {
        now = Clock::now();
        // A heartbeat is needed even if the helper has plenty of audio. A level
        // byte counts as one. Read all that is waiting so a moving slider cannot
        // queue up behind the audio.
        unsigned char input[64];
        const ssize_t count = recv(fd, input, sizeof(input), MSG_DONTWAIT);
        if (count == 0) return 'C';
        for (ssize_t i = 0; i < count; ++i) {
            if (input[i] >= levelFlag && input[i] <= levelFlag + levelMax)
                separator.setLevel(input[i] - levelFlag);
            else if (input[i] != '+') return 'C';
        }
        if (count > 0) lastBeat = now;
        else if (errno != EAGAIN && errno != EWOULDBLOCK) return 'C';
        if (now - lastBeat > heartbeatLimit) return 'L';
        if (auto fault = active.fault.load()) return fault;
        if (now - lastAudio > 400ms || out.underruns.load() > 3) return 'L';
        if (!reported && now - startedAt > 500ms) return 'L';
        if (now >= nextCheck) {
            Float64 current = 0;
            if (!sameOutput(speaker, music, ids) || !out.uses(speaker) ||
                !readProperty(tap.device, kAudioDevicePropertyNominalSampleRate, current) ||
                current != rate) return 'C';
            nextCheck = now + 100ms;
        }
        if (!active.ring.pop(block, frames)) {
            usleep(1000);
            continue;
        }
        const bool silent = std::all_of(block, block + frames, [](Stereo s) {
            return std::fabs(s.left) < .0001f && std::fabs(s.right) < .0001f;
        });
        silence = silent ? silence + 1 : 0;
        if (silence >= 65) return 'S';
        if (!separator.process(block, frames) || !out.ring.push(block, frames))
            return 'L';
        if (queued < primePackets && ++queued == primePackets)
            out.ready.store(true, std::memory_order_release);
        if (!reported && out.rendered.load(std::memory_order_acquire)) {
            const auto begin = active.firstHostTime.load(), end = out.firstHostTime.load();
            const double queuedMs = end > begin && begin
                ? AudioConvertHostTimeToNanos(end - begin) / 1e6 : primePackets * 10.;
            const double delayMs = (queuedMs < 500 ? queuedMs : primePackets * 10.) +
                                   separator.delay * 1000. / rate;
            char message[32];
            const int len = snprintf(message, sizeof(message), "D %ld\n", std::lround(delayMs));
            if (!sendAll(fd, message, len)) return 'C';
            reported = true;
        }
        lastAudio = now;
        alarm(3);
    }
}

char processMusic(int fd) {
    AudioObjectID speaker = 0;
    if (!readProperty(systemID, kAudioHardwarePropertyDefaultOutputDevice, speaker) || !speaker)
        return 'O';
    bool wrongOutput = false;
    NSArray<NSNumber*>* ids = players(music, speaker, &wrongOutput);
    if (wrongOutput) return 'O';
    if (ids.count == 0) return 'P';
    UInt32 packet = 0;
    if (char error = testSignal(fd, ids, &packet)) return error;
    Separator separator;
    if (!separator.open(packet * 100.)) return 'A';

    // Destruction stops the renderer before the player is released.
    Tap tap;
    Output out;
    if (!out.start(speaker, packet * 100.)) return 'O';
    const auto deadline = Clock::now() + 500ms;
    while (!out.pulling.load(std::memory_order_acquire)) {
        pollfd peer{fd, POLLIN, 0};
        if (poll(&peer, 1, 0) != 0) return 'C';
        if (Clock::now() >= deadline) return 'O';
        usleep(1000);
    }
    if (!sendAll(fd, "R\n", 2) || !receive(fd, 'G', 2000) ||
        !sameOutput(speaker, music, ids) || !out.uses(speaker)) return 'C';
    // Even a stuck driver or model cannot hold the tap past this watchdog.
    alarm(3);
    if (char error = tap.start(ids, true, active)) return error;
    if (tap.packet != packet) return 'C';
    return stream(fd, tap, out, separator, speaker, ids);
}

int probe() {
    Separator voice;
    if (!voice.open(44100.)) return 1;
    puts("Afterglow Karaoke available");
    return 0;
}
}  // namespace

int main(int argc, char** argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "--check")) return 0;
        if (argc == 2 && !strcmp(argv[1], "--probe")) return probe();
        if (argc != 2) return 2;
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
        timeval timeout{0, 200000};
        if (setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout))) return 3;
        const int lock = sessionLock();
        const char message[] = {lock < 0 ? 'B' : processMusic(fd), '\n'};
        alarm(0);
        sendAll(fd, message, sizeof(message));
        if (lock >= 0) close(lock);
        close(fd);
        return 0;
    }
}
