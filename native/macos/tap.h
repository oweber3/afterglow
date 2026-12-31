#pragma once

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

static NSArray<NSNumber*>* players(NSString* bundle, AudioObjectID speaker, bool* wrongOutput = nullptr) {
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
        if (!usesSpeaker(idNumber, speaker)) {
            if (wrongOutput) *wrongOutput = true;
            return @[];
        }
        [selected addObject:@(idNumber)];
    }
    return [selected sortedArrayUsingSelector:@selector(compare:)];
}

struct Input {
    AudioRing ring;
    std::atomic<uint32_t> fault{0};
    std::atomic<uint64_t> firstHostTime{0};
};

// Separate static storage for the two IOProcs survives even a late HAL callback.
static Input preview, active;

static OSStatus capture(AudioObjectID, const AudioTimeStamp*, const AudioBufferList* input,
                        const AudioTimeStamp* timestamp, AudioBufferList*, const AudioTimeStamp*, void* ptr) {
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
    if (!state.firstHostTime.load(std::memory_order_relaxed) && timestamp &&
        (timestamp->mFlags & kAudioTimeStampHostTimeValid))
        state.firstHostTime.store(timestamp->mHostTime, std::memory_order_release);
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

static bool sameOutput(AudioObjectID speaker, NSString* bundle, NSArray<NSNumber*>* ids) {
    @autoreleasepool {
        AudioObjectID current = 0;
        return readProperty(systemID, kAudioHardwarePropertyDefaultOutputDevice, current) &&
               current == speaker && [players(bundle, speaker) isEqualToArray:ids];
    }
}

static char testSignal(int fd, NSArray<NSNumber*>* ids, UInt32* packet = nullptr) {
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
        for (UInt32 i = 0; i < check.packet; ++i) {
            if (std::fabs(block[i].left) > .0001f || std::fabs(block[i].right) > .0001f) {
                if (packet) *packet = check.packet;
                return 0;
            }
        }
    }
    return 'S';
}
