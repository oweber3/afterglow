// Offline/in-process effect host. No device, tap, microphone, or model files.
#include <AudioToolbox/AudioToolbox.h>
#include <cmath>
#include <cstring>
#include <memory>
#include <new>

namespace {
constexpr auto wetDry = kAUSoundIsolationParam_WetDryMixPercent;
constexpr auto sound = kAUSoundIsolationParam_SoundToIsolate;

struct Isolation {
    explicit Isolation(UInt32 hop) : hop(hop) {}

    const UInt32 hop;
    AudioUnit unit = nullptr;
    bool initialized = false;
    Float64 sampleTime = 0;
    const float *input = nullptr;
    UInt32 offset = 0;

    ~Isolation() {
        if (initialized) AudioUnitUninitialize(unit);
        if (unit) AudioComponentInstanceDispose(unit);
    }

    static OSStatus pull(void *ref, AudioUnitRenderActionFlags *, const AudioTimeStamp *,
                         UInt32, UInt32 frames, AudioBufferList *buffers) {
        auto &host = *static_cast<Isolation *>(ref);
        if (buffers->mNumberBuffers != 2 || frames > host.hop - host.offset)
            return kAudio_ParamError;
        for (UInt32 channel = 0; channel < 2; ++channel) {
            auto &buffer = buffers->mBuffers[channel];
            const float *data = host.input + channel * host.hop + host.offset;
            UInt32 bytes = frames * sizeof(float);
            if (buffer.mData) {
                if (buffer.mDataByteSize < bytes) return kAudio_ParamError;
                std::memcpy(buffer.mData, data, bytes);
            } else {
                buffer.mData = const_cast<float *>(data);
            }
            buffer.mDataByteSize = bytes;
        }
        host.offset += frames;
        return noErr;
    }

    OSStatus render(const float *in, float *out) {
        input = in;
        offset = 0;
        AudioTimeStamp timestamp{};
        timestamp.mFlags = kAudioTimeStampSampleTimeValid;
        timestamp.mSampleTime = sampleTime;
        AudioUnitRenderActionFlags flags = 0;
        // AudioBufferList declares one trailing buffer. Provide space for both planes.
        struct {
            UInt32 count;
            AudioBuffer buffers[2];
        } output{2, {{1, hop * UInt32(sizeof(float)), out}, {1, hop * UInt32(sizeof(float)), out + hop}}};
        OSStatus status = AudioUnitRender(unit, &flags, &timestamp, 0, hop,
                                          reinterpret_cast<AudioBufferList *>(&output));
        input = nullptr;
        if (status) return status;
        sampleTime += hop;
        if (flags & kAudioUnitRenderAction_OutputIsSilence) {
            std::memset(out, 0, 2 * hop * sizeof(float));
            return noErr;
        }
        for (UInt32 channel = 0; channel < 2; ++channel) {
            auto &buffer = output.buffers[channel];
            if (!buffer.mData || buffer.mDataByteSize != hop * sizeof(float))
                return kAudio_ParamError;
            float *destination = out + channel * hop;
            if (buffer.mData != destination)
                std::memmove(destination, buffer.mData, buffer.mDataByteSize);
        }
        return noErr;
    }
};

struct Failure {
    const char *operation;
    OSStatus status;
};

void check(OSStatus status, const char *operation) {
    if (status) throw Failure{operation, status};
}

void setParameter(AudioUnit unit, AudioUnitParameterID param, float value, const char *operation) {
    AudioUnitParameterInfo info{};
    UInt32 size = sizeof(info);
    check(AudioUnitGetProperty(unit, kAudioUnitProperty_ParameterInfo,
                               kAudioUnitScope_Global, param, &info, &size), operation);
    if ((info.flags & kAudioUnitParameterFlag_CFNameRelease) && info.cfNameString)
        CFRelease(info.cfNameString);
    if (!(info.minValue <= value && value <= info.maxValue))
        throw Failure{operation, kAudio_ParamError};
    check(AudioUnitSetParameter(unit, param, kAudioUnitScope_Global, 0, value, 0), operation);
}

void confirmParameter(AudioUnit unit, AudioUnitParameterID param, float expected, const char *operation) {
    float actual = 0;
    check(AudioUnitGetParameter(unit, param, kAudioUnitScope_Global, 0, &actual), operation);
    if (actual != expected) throw Failure{operation, kAudio_ParamError};
}

OSStatus open(double rate, float model, float mix, void **handle, double *latency, const char **operation) {
    try {
        const AudioComponentDescription description{kAudioUnitType_Effect,
            kAudioUnitSubType_AUSoundIsolation, kAudioUnitManufacturer_Apple, 0, 0};
        AudioComponent component = AudioComponentFindNext(nullptr, &description);
        if (!component) throw Failure{"locating the installed Audio Unit", kAudio_ParamError};
        const auto hop = static_cast<UInt32>(rate / 100);
        std::unique_ptr<Isolation> host(new (std::nothrow) Isolation(hop));
        if (!host) throw Failure{"allocating the Audio Unit host", memFullErr};
        check(AudioComponentInstanceNew(component, &host->unit), "opening the Audio Unit");

        const AudioStreamBasicDescription format{rate, kAudioFormatLinearPCM,
            kAudioFormatFlagsNativeFloatPacked | kAudioFormatFlagIsNonInterleaved,
            sizeof(float), 1, sizeof(float), 2, 32, 0};
        check(AudioUnitSetProperty(host->unit, kAudioUnitProperty_StreamFormat,
                                   kAudioUnitScope_Input, 0, &format, sizeof(format)),
              "setting the stereo input format");
        check(AudioUnitSetProperty(host->unit, kAudioUnitProperty_StreamFormat,
                                   kAudioUnitScope_Output, 0, &format, sizeof(format)),
              "setting the stereo output format");
        setParameter(host->unit, sound, model, "selecting the voice model");
        setParameter(host->unit, wetDry, mix, "setting the voice mix");
        const AURenderCallbackStruct callback{Isolation::pull, host.get()};
        check(AudioUnitSetProperty(host->unit, kAudioUnitProperty_SetRenderCallback,
                                   kAudioUnitScope_Input, 0, &callback, sizeof(callback)),
              "connecting the Audio Unit input");

        check(AudioUnitInitialize(host->unit), "initializing the Audio Unit");
        host->initialized = true;
        // Process 200 ms of silence to exercise the model before opening the live tap.
        constexpr UInt32 maxHop = 480;
        float silence[2 * maxHop]{}, output[2 * maxHop];
        for (int i = 0; i < 20; ++i)
            check(host->render(silence, output), "warming up the voice model");
        confirmParameter(host->unit, sound, model, "checking the selected voice model");
        confirmParameter(host->unit, wetDry, mix, "checking the voice mix");
        UInt32 size = sizeof(*latency);
        check(AudioUnitGetProperty(host->unit, kAudioUnitProperty_Latency,
                                   kAudioUnitScope_Global, 0, latency, &size),
              "reading the Audio Unit latency");
        if (!std::isfinite(*latency) || *latency < 0)
            throw Failure{"checking the Audio Unit latency", kAudio_ParamError};

        *handle = host.release();
        return noErr;
    } catch (const Failure &failure) {
        *operation = failure.operation;
        return failure.status;
    }
}
}  // namespace

extern "C" OSStatus vocal_isolation_open_at_rate(double rate, int preferHighQuality,
                                                 float mix, void **handle,
                                          double *latency, int *highQuality, const char **operation) {
    *highQuality = false;
    if (rate != 44100 && rate != 48000) {
        *operation = "checking the sample rate";
        return kAudio_ParamError;
    }
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 150000
    if (__builtin_available(macOS 15.0, *)) {
        if (preferHighQuality &&
            open(rate, kAUSoundIsolationSoundType_HighQualityVoice, mix, handle, latency, operation) == noErr) {
            *highQuality = true;
            return noErr;
        }
    }
#endif
    return open(rate, kAUSoundIsolationSoundType_Voice, mix, handle, latency, operation);
}

extern "C" OSStatus vocal_isolation_open(int preferHighQuality, float mix, void **handle,
                                          double *latency, int *highQuality, const char **operation) {
    return vocal_isolation_open_at_rate(44100., preferHighQuality, mix, handle,
                                        latency, highQuality, operation);
}

extern "C" OSStatus vocal_isolation_render(void *host, const float *input, float *output) {
    return static_cast<Isolation *>(host)->render(input, output);
}

extern "C" void vocal_isolation_close(void *host) {
    delete static_cast<Isolation *>(host);
}
