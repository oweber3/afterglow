// Small WASAPI bridge. One caller, one MTA thread, one process tree.
// The callback only obtains IAudioClient. Audio stays in the caller's buffers.
#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <wrl.h>
#include <cstring>

using namespace Microsoft::WRL;
using Completion = IActivateAudioInterfaceCompletionHandler;

struct Activation final : RuntimeClass<RuntimeClassFlags<ClassicCom>, Completion, FtmBase> {
    HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    ComPtr<IAudioClient> client;
    HRESULT status = E_PENDING;
    ~Activation() { if (done) CloseHandle(done); }

    HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
        ComPtr<IUnknown> result;
        HRESULT hr = op->GetActivateResult(&status, &result);
        if (FAILED(hr)) status = hr;
        if (SUCCEEDED(status)) status = result.As(&client);
        SetEvent(done);
        return S_OK;
    }
};

static WAVEFORMATEX fmt{WAVE_FORMAT_IEEE_FLOAT, 2, 44100, 352800, 8, 32, 0};
static ComPtr<IAudioClient> stream;
static ComPtr<IAudioCaptureClient> reader;
static UINT32 discontinuities;
static UINT32 underruns;

#define CHECK(expr) do { HRESULT hr = (expr); if (FAILED(hr)) return hr; } while (0)

extern "C" __declspec(dllexport) HRESULT setStereo(IChannelAudioVolume* volume, float gain) {
    const float channels[] = {gain, gain};
    return volume->SetAllVolumes(2, channels, nullptr);
}

extern "C" __declspec(dllexport) UINT32 captureGaps() { return discontinuities; }
extern "C" __declspec(dllexport) UINT32 renderGaps() { return underruns; }

extern "C" __declspec(dllexport) HRESULT startTap(DWORD pid) {
    if (stream || !pid || pid == GetCurrentProcessId()) return E_INVALIDARG;
    auto handler = Make<Activation>();
    if (!handler || !handler->done) return E_OUTOFMEMORY;
    AUDIOCLIENT_ACTIVATION_PARAMS params{};
    params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams = {pid, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE};
    PROPVARIANT args{};
    args.vt = VT_BLOB;
    args.blob = {sizeof(params), reinterpret_cast<BYTE*>(&params)};
    ComPtr<IActivateAudioInterfaceAsyncOperation> op;
    CHECK(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
          __uuidof(IAudioClient), &args, handler.Get(), &op));
    if (WaitForSingleObject(handler->done, 3000) != WAIT_OBJECT_0)
        return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
    CHECK(handler->status);
    auto client = handler->client;
    CHECK(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK |
          AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, 1000000, 0, &fmt, nullptr));
    ComPtr<IAudioCaptureClient> capture;
    CHECK(client->GetService(IID_PPV_ARGS(&capture)));
    CHECK(client->Start());
    stream = client;
    discontinuities = 0;
    reader = capture;
    return S_OK;
}

// Return one packet's frame count, zero while empty, or a negative HRESULT.
extern "C" __declspec(dllexport) LONG readTap(float* dst, UINT32 capacity) {
    if (!reader) return E_UNEXPECTED;
    BYTE* data = nullptr;
    UINT32 frames = 0;
    DWORD flags = 0;
    CHECK(reader->GetBuffer(&data, &frames, &flags, nullptr, nullptr));
    if (!frames) return 0;
    if (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) ++discontinuities;
    if (frames <= capacity) {
        if (flags & AUDCLNT_BUFFERFLAGS_SILENT) std::memset(dst, 0, frames * 8);
        else std::memcpy(dst, data, frames * 8);
    }
    CHECK(reader->ReleaseBuffer(frames));
    return frames <= capacity ? static_cast<LONG>(frames) : E_BOUNDS;
}

extern "C" __declspec(dllexport) void stopTap() {
    if (stream) stream->Stop();
    reader.Reset();
    stream.Reset();
}

// Render to the same endpoint as the player, in a separate process/session.
static ComPtr<IAudioClient> output;
static ComPtr<IAudioRenderClient> writer;
static UINT32 capacity;
static bool started;

extern "C" __declspec(dllexport) HRESULT openOutput(LPCWSTR id) {
    if (output) return E_UNEXPECTED;
    ComPtr<IMMDeviceEnumerator> devices;
    CHECK(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                           IID_PPV_ARGS(&devices)));
    ComPtr<IMMDevice> device;
    CHECK(devices->GetDevice(id, &device));
    ComPtr<IAudioClient> client;
    CHECK(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client));
    CHECK(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_NOPERSIST |
          AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
          600000, 0, &fmt, nullptr));
    CHECK(client->GetBufferSize(&capacity));
    CHECK(client->GetService(IID_PPV_ARGS(&writer)));
    output = client;
    underruns = 0;
    started = false;
    return S_OK;
}

// Never block indefinitely on a stalled device. Return the queue depth before
// this packet. Keep 40 ms in reserve at startup. With 20 ms the drain can
// coincide with the next write even when the audio thread meets its deadline.
static constexpr UINT32 preroll = 44100 * 40 / 1000;
extern "C" __declspec(dllexport) LONG render(const float* data, UINT32 frames) {
    if (!writer || !frames || frames > capacity) return E_INVALIDARG;
    ULONGLONG deadline = GetTickCount64() + 100;
    UINT32 padding;
    for (;;) {
        CHECK(output->GetCurrentPadding(&padding));
        if (frames + padding <= capacity) break;
        if (!started) {
            // The device may have granted a smaller buffer than requested.
            CHECK(output->Start());
            started = true;
        }
        if (GetTickCount64() >= deadline) return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
        Sleep(1);
    }
    if (started && !padding) ++underruns;
    BYTE* dest;
    CHECK(writer->GetBuffer(frames, &dest));
    std::memcpy(dest, data, frames * 8);
    CHECK(writer->ReleaseBuffer(frames, 0));
    if (!started && frames + padding >= preroll) {
        CHECK(output->Start());
        started = true;
    }
    return static_cast<LONG>(padding);
}

extern "C" __declspec(dllexport) void closeOutput() {
    if (output) output->Stop();
    writer.Reset();
    output.Reset();
}
