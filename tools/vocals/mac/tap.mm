// Short-lived, private Core Audio capture helper. No files, mixer changes or network.
#import <Foundation/NSDictionary.h>
#import <Foundation/NSValue.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/AudioHardwareTapping.h>

#include "stereo.h"
#include <chrono>
#include <cmath>
#include <poll.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <vector>

using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
constexpr auto systemID = kAudioObjectSystemObject;

static AudioObjectPropertyAddress address(AudioObjectPropertySelector key,
        AudioObjectPropertyScope scope = kAudioObjectPropertyScopeGlobal) {
    return {key, scope, kAudioObjectPropertyElementMain};
}

template<class T>
static bool readProperty(AudioObjectID id, AudioObjectPropertySelector key, T& value) {
    auto prop = address(key);
    UInt32 size = sizeof(value);
    return AudioObjectGetPropertyData(id, &prop, 0, nullptr, &size, &value) == noErr
           && size == sizeof(value);
}

static std::vector<AudioObjectID> objects(AudioObjectID id, AudioObjectPropertyAddress prop) {
    UInt32 bytes = 0;
    if (AudioObjectGetPropertyDataSize(id, &prop, 0, nullptr, &bytes) || !bytes ||
        bytes % sizeof(AudioObjectID)) return {};
    std::vector<AudioObjectID> ids(bytes / sizeof(AudioObjectID));
    if (AudioObjectGetPropertyData(id, &prop, 0, nullptr, &bytes, ids.data())) return {};
    ids.resize(bytes / sizeof(AudioObjectID));
    return ids;
}

static bool usesSpeaker(AudioObjectID processID, AudioObjectID speaker) {
    auto devices = objects(processID, address(kAudioProcessPropertyDevices,
                                               kAudioObjectPropertyScopeOutput));
    return devices.size() == 1 && devices.front() == speaker;
}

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

static NSArray<NSNumber*>* players(NSString* bundle, AudioObjectID speaker) {
    NSMutableArray<NSNumber*>* selected = [NSMutableArray array];
    for (auto idNumber : objects(systemID, address(kAudioHardwarePropertyProcessObjectList))) {
        UInt32 playing = 0;
        CFStringRef name = nullptr;
        if (!readProperty(idNumber, kAudioProcessPropertyIsRunningOutput, playing) || !playing ||
            !readProperty(idNumber, kAudioProcessPropertyBundleID, name) || !name) continue;
        NSString* app = (__bridge_transfer NSString*)name;
        if (![app isEqualToString:bundle] &&
            !([bundle isEqualToString:@"com.spotify.client"] &&
              [app hasPrefix:@"com.spotify.client.helper"])) continue;
        if (!usesSpeaker(idNumber, speaker)) return @[];
        [selected addObject:@(idNumber)];
    }
    return [selected sortedArrayUsingSelector:@selector(compare:)];
}

struct Input {
    AudioRing ring;
    std::atomic<uint32_t> fault{0};
};

// Separate static storage for the two IOProcs survives even a late HAL callback.
static Input preview, active;

static OSStatus capture(AudioObjectID, const AudioTimeStamp*, const AudioBufferList* input,
                        const AudioTimeStamp*, AudioBufferList*, const AudioTimeStamp*, void* ptr) {
    auto& state = *static_cast<Input*>(ptr);
    if (!input || !input->mNumberBuffers) return noErr;
    const auto& first = input->mBuffers[0];
    if (!first.mData || !first.mDataByteSize) return noErr;
    const float* right = nullptr;
    if (input->mNumberBuffers == 2 && first.mNumberChannels == 1 &&
        input->mBuffers[1].mNumberChannels == 1 && input->mBuffers[1].mData &&
        input->mBuffers[1].mDataByteSize == first.mDataByteSize) {
        right = static_cast<const float*>(input->mBuffers[1].mData);
    } else if (input->mNumberBuffers != 1 || first.mNumberChannels != 2) {
        state.fault.store('F');
        return noErr;
    }
    const UInt32 stride = right ? sizeof(float) : sizeof(Stereo);
    if (first.mDataByteSize % stride) state.fault.store('F');
    else if (!state.ring.push(static_cast<const float*>(first.mData), right,
                             first.mDataByteSize / stride)) state.fault.store('L');
    return noErr;
}

struct Tap {
    AudioObjectID tap = 0, device = 0;
    AudioDeviceIOProcID proc = nullptr;
    bool running = false;
    UInt32 packet = 0;

    ~Tap() {
        if (running) AudioDeviceStop(device, proc);
        if (proc) AudioDeviceDestroyIOProcID(device, proc);
        if (device) AudioHardwareDestroyAggregateDevice(device);
        if (tap) AudioHardwareDestroyProcessTap(tap);
    }

    char start(NSArray<NSNumber*>* ids, bool mute, Input& state) {
        if (!ids.count) return 'P';
        CATapDescription* spec = [[CATapDescription alloc] initStereoMixdownOfProcesses:ids];
        [spec setName:@"Afterglow Vocal Level"];
        [spec setPrivate:YES];
        [spec setMuteBehavior:mute ? CATapMutedWhenTapped : CATapUnmuted];
        if (AudioHardwareCreateProcessTap(spec, &tap) || !tap) return 'T';

        AudioStreamBasicDescription format{};
        if (!readProperty(tap, kAudioTapPropertyFormat, format) ||
            format.mFormatID != kAudioFormatLinearPCM || !(format.mFormatFlags & kAudioFormatFlagIsFloat) ||
            format.mBitsPerChannel != 32 || format.mChannelsPerFrame != 2) return 'F';

        // The only input is our tap. No microphone or hardware subdevice.
        NSDictionary* config = @{
            @kAudioAggregateDeviceNameKey: @"Afterglow Vocal Level",
            @kAudioAggregateDeviceUIDKey: [[NSUUID UUID] UUIDString],
            @kAudioAggregateDeviceIsPrivateKey: @YES,
            @kAudioAggregateDeviceTapAutoStartKey: @NO,
            @kAudioAggregateDeviceTapListKey: @[@{
                @kAudioSubTapUIDKey: [[spec UUID] UUIDString],
                @kAudioSubTapDriftCompensationKey: @YES
            }]
        };
        if (AudioHardwareCreateAggregateDevice((__bridge CFDictionaryRef)config, &device) ||
            !device) return 'T';
        // The aggregate runs the IOProc. Its rate can differ from the tap's ASBD.
        Float64 rate = 0;
        if (!readProperty(device, kAudioDevicePropertyNominalSampleRate, rate) ||
            (rate != 44100 && rate != 48000)) return 'F';
        packet = static_cast<UInt32>(rate / 100);
        if (AudioDeviceCreateIOProcID(device, capture, &state, &proc) || !proc ||
            AudioDeviceStart(device, proc)) return 'T';
        running = true;
        return 0;
    }
};

static bool sendAll(int fd, const void* bytes, size_t length) {
    auto p = static_cast<const char*>(bytes);
    while (length) {
        const ssize_t sent = send(fd, p, length, 0);
        if (sent <= 0) return false;
        length -= sent;
        p += sent;
    }
    return true;
}

static bool reply(int fd, char expected) {
    char value;
    return recv(fd, &value, 1, 0) == 1 && value == expected;
}

static bool sameOutput(AudioObjectID speaker, NSString* bundle, NSArray<NSNumber*>* ids) {
    @autoreleasepool {
        AudioObjectID current = 0;
        return readProperty(systemID, kAudioHardwarePropertyDefaultOutputDevice, current) &&
               current == speaker && [players(bundle, speaker) isEqualToArray:ids];
    }
}

static char testSignal(int fd, NSArray<NSNumber*>* ids) {
    Tap check;
    if (char error = check.start(ids, false, preview)) return error;
    Stereo block[480];
    const auto until = Clock::now() + 4s;
    while (Clock::now() < until) {
        pollfd peer{fd, POLLIN, 0};
        if (poll(&peer, 1, 0) != 0) return 'C';
        if (auto fault = preview.fault.load()) return fault;
        if (!preview.ring.pop(block, check.packet)) {
            usleep(1000);
            continue;
        }
        for (UInt32 i = 0; i < check.packet; ++i)
            if (std::fabs(block[i].left) > .0001f || std::fabs(block[i].right) > .0001f) return 0;
    }
    return 'S';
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
