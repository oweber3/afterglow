# Vocal Level · Windows and macOS feasibility lab

**Experimental.** Start with the two bundled samples. Spotify playback and [Mac live capture](#try-it-on-a-mac) still need verification. On Windows a double crash can leave a player effectively silent until the demo starts again. See [recovery instructions](#try-it-on-windows).

Vocal Level is a standalone tool. Changing the method here leaves the desktop app’s Karaoke feature alone. There is no microphone, server, driver installation or cloud inference.

## Compare vocal removal

Choose **Glass** (centered lead) or **Paper** (off-center lead and echoes), set **Vocal volume** to **0%**, select **Adaptive stereo** and press **Listen**. Press **Stop** to switch methods. Compare with **Center mask** on Windows or **Apple voice isolation (built in)** on Mac. The samples leave player settings alone. At **100%** the separator returns the original mix after its processing delay.

To measure both songs without playing sound, run these commands from the checkout using Python 3.12 with NumPy and SoundFile. The optional WAV folder must have room for new files. Existing recordings are never overwritten.

```sh
# Windows
.venv/Scripts/python -m tools.vocals.compare --method adaptive --wav-dir .venv/listen
# macOS after running the Mac launcher
.venv/bin/python -m tools.vocals.compare --method adaptive --reference apple --wav-dir .venv/listen
```

Open `glass-listen.wav` or `paper-listen.wav` in that folder. Each plays the mix, the previous method, Adaptive stereo and the true backing, with half a second between takes and no volume matching. The shorter candidate and reference files have the processing delay removed for direct comparison.

The [comparison](compare.py) regenerates only the original instruments, checks them against the instrumental intro and subtracts them from each bundled mix to recover the voice. It sends the full mix to each processor in 10 ms packets. The JSON includes two separate checks.

- **Coherent residual ratio** compares how much of the original vocal waveform remains after accounting for the backing. A ratio of 4 means one quarter of the fitted vocal amplitude, a 12.04 dB improvement. A change in phase can make this look too good.
- **Differential residual ratio** compares how much the output changes when the voice is added to the backing. This includes shifted vocals and damage to instruments caused by the voice. Check backing retention and backing SDR alongside both ratios. Silencing everything would remove the voice and score 0 dB backing SDR.

### Adaptive stereo results

On 2026-12-30, [Windows](results/windows.json) and an [M2 MacBook Air](results/macos.json) produced the same rounded scores for Adaptive stereo at 0% vocal volume. Windows used Python 3.12.10 and NumPy 2.5.5. The Mac ran macOS 27.3.1 with Python 3.12.10 and Apple's High Quality Voice model. Higher ratios mean less vocal leakage. Retention and SDR columns show the previous method followed by Adaptive stereo.

| Previous method | Song | Coherent ratio | Differential ratio | Backing retained | Backing SDR |
|---|---|---:|---:|---:|---:|
| Windows Center mask | Glass | 4.69× | 1.10× | 89.07 → 89.84% | 10.62 → 11.04 dB |
| Windows Center mask | Paper | 10.05× | 2.68× | 84.06 → 80.54% | 4.68 → 7.33 dB |
| Mac Apple HQ | Glass | 7.19× | 2.17× | 96.10 → 89.84% | 9.25 → 11.04 dB |
| Mac Apple HQ | Paper | 4.69× | 2.01× | 95.51 → 80.54% | 8.76 → 7.33 dB |

The fourfold target holds for the fitted lead on these two synthetic mixes. We used both while developing the filter. The broader differential check improved by 1.10–2.68×. Apple preserved more backing on both and had better backing SDR on Paper. Listen for quieter centered instruments, especially with mono input. These results cannot predict performance on real singers.

[Adaptive stereo](adaptive.py) tracks the width of strong vocal frequencies and suppresses some stereo reflections when the lead spreads out. It uses NumPy and needs no model files. Its 6,144-frame window adds **139 ms** before device buffering, compared with 23 ms for Center mask and 143 ms for Apple HQ. Across the two clips the slower 95th-percentile time per 10 ms packet was 0.73 ms on Windows and 0.31 ms on Mac. Adaptive stereo is first in the Windows method list. Apple voice isolation remains first on Mac.

The Windows live test sent 1,600 ten-millisecond packets of quiet generated audio over VB-Cable with zero capture gaps or render underruns. Player channel gains returned to unity. The separate generated-tone probe (`python -m tools.vocals.probe --method adaptive`) estimated 212 ms of added delay versus 95 ms with Center mask. The observation recorder warned of discontinuities, so treat those estimates as approximate. Mac tests exercised the actual Audio Unit offline and simulated 44.1 and 48 kHz tap packets. They did not test a live Mac player.

## Earlier listening comparisons

Both comparisons play the same passage six times, separated by half a second. The files are [Glass](clips/glass-compare.mp3) and [Paper](clips/paper-compare.mp3). Start at low volume. No per-take loudness normalization was applied.

| Take | Glass starts at | Paper starts at | What to listen for |
|---|---:|---:|---|
| Original | 0 s | 0 s | An instrumental bar, then the lead |
| Center cancellation | 11.2 s | 9.2 s | The missing kick and bass. Check mono playback too. |
| Center mask | 22.4 s | 18.4 s | Clear reduction on Glass. Reflections and words leak on Paper. |
| StemgenRT vocal specialist | 33.6 s | 27.6 s | Better backing on Paper, but still an audible singer |
| StemgenRT Balanced | 44.9 s | 36.8 s | Compare the percussion against the smaller specialist |
| HarmoChrono INT8 | 56.1 s | 46.0 s | Cleanest backing here. Listen for consonants and texture changes. |

[Glass original](clips/glass-before.flac) has a centered, dry voice. [Paper original](clips/paper-before.flac) has a lower voice, unequal left/right gain, delayed copies and a busier center. The synthetic voices are conspicuously artificial. These tests cannot predict results on real singers, choirs, mono masters or protected streams.

## Try it on a Mac

Use macOS 14.2 or later on Apple silicon or Intel, Python 3.12 with Tk and the Xcode command line tools. The lab uses the current user's default stereo output. It does not need a virtual audio driver. From the checkout or extracted source bundle, run:

```bash
bash tools/vocals/run-mac.sh
```

The launcher sets up a local Python environment, installs the player dependencies if needed, builds the isolation library and ad-hoc signs the tap helper, then opens the slider. **Apple voice isolation (built in)** is the Mac default. To compare it with **Center mask**, stop playback, change the method and listen again with the same source and slider setting. Both run locally without model downloads. For the optional StemgenRT specialist, review the noncommercial terms under [cost and licensing](#cost-and-licensing) first. Run `bash tools/vocals/run-mac.sh --specialist` to install the neural runtime and verify just the Independent weights. No downloads occur during playback.

1. Choose **Glass** or **Paper**, press **Listen** and move the slider. Samples bypass the tap and require no capture permission. **Stop** or Esc ends the trial.
2. Play audio locally in **Music** or **Spotify**, select that player in the lab and press **Listen**. Grant **Vocal Level Tap** system audio recording access if prompted. If the prompt takes longer than the signal check, press **Listen** again after granting access. Keep the player on the default device. Remote playback and browser tabs are unsupported.
3. Press **Stop** and check that native playback returns. Restart the lab after changing devices. If a tap remains active, quit **Vocal Level Tap** in Activity Monitor. The helper never writes player volumes or changes the system output.

## Try it on Windows

Windows 11 x64, Python 3.12, Visual Studio 2022 Build Tools with Desktop development with C++ and the Windows 11 SDK. Run from the worktree root in PowerShell. The first three commands prepare a fresh checkout.

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt -r tools\vocals\requirements.txt
.\tools\vocals\build.cmd
.venv\Scripts\python -m tools.vocals
```

Choose Glass or Paper first. Press **Listen**, move **Vocal volume** from 100% to 0%, and use **Stop** or Esc. These choices process the bundled generated mixes in memory and loop them. They do not change any player session. Only SoundFile beyond the repo dependencies is needed for these samples with the two DSP methods. The DLL builds under the ignored worktree environment.

For an experimental player trial, start one local desktop player on a shared stereo endpoint at low volume. Select it explicitly. The demo needs one active matching render session, unmuted with unity channel balance. It targets Apple Music's package family so a helper such as AMPLibraryAgent can own playback. Spotify matches the active Spotify.exe. Web players, Spotify Connect playback on another device and multiple matching sessions are out of scope. If the tap is silent the demo leaves playback alone. After a long pause or session change, start the demo again.

**Recovery.** If both processes disappear, reopen this same demo with the player active on the same device, or run `.venv\Scripts\python -m tools.vocals.windows --restore` from this worktree. Keep the worktree environment until recovery finishes. This command only restores marked channels that still have the demo's exact gain. If a device is missing, reconnect it and retry. No player-wide mute or default-device routing needs undoing.

For noncommercial model evaluation only, review the licenses below and run the following. The first command downloads and verifies the three model files in the ignored environment. The second regenerates the two songs, times five processors in separate processes and writes generated clips only. Regeneration needs FFmpeg with Flite and MP3 support. Neither playback path downloads anything. The optional specialist becomes available after its weights are present.

```powershell
.venv\Scripts\python -m tools.vocals.models
.venv\Scripts\python -m tools.vocals.bench
.venv\Scripts\python -m pytest -q tests/test_vocal_removal.py
```

## Measured separation

Windows 11 build 26300, Ryzen 5 7600X3D, 12 logical processors, RTX 5070, Python 3.12.10, NumPy 2.5.5, ONNX Runtime 1.32 CPU. Two runs produced the same rounded quality scores. The script in [songs.py](songs.py) creates isolated 44.1 kHz stems with an original score and lyrics, Flite phoneme material and WORLD pitch and timing synthesis. Neither model sees the stems separately.

- Glass, 112 BPM, 10.71 s. “Rain taps the glass / Blue lights roll past / Write me a road / Right through the mist.”
- Paper, 138 BPM, 8.70 s. “Fold up the sun / Tuck in one spark / Float it down stream / Light up the dark.”

Each cell below shows **vocal drop in dB / backing amplitude retained in % / backing SDR in dB** at 0% vocals. Higher drop and SDR are better. Retention should be close to 100. The joint least-squares fit of output to the known voice and backing estimates coherent leakage and gain. Drop is −20 log10 of the absolute fitted vocal gain. It can overstate removal when the remaining voice changes phase or moves sideways. SDR compares backing power with the power of the entire output error against the unscaled backing, including damaged instruments. Center cancellation illustrates why drop alone is misleading.

| Processor | Glass | Paper |
|---|---:|---:|
| Center cancellation | 56.70 / 14.27 / 0.67 | 15.66 / 12.63 / 0.06 |
| Stereo center mask | 17.75 / 89.07 / 10.62 | 5.45 / 84.06 / 4.68 |
| StemgenRT specialist | 9.45 / 97.12 / 7.76 | 10.41 / 94.61 / 8.40 |
| StemgenRT Balanced | 10.73 / 97.04 / 9.05 | 10.22 / 94.93 / 8.51 |
| HarmoChrono INT8 | 27.99 / 97.42 / 16.40 | 24.17 / 97.01 / 14.27 |

The center canceller subtracts the mono sum from both channels. The mask subtracts a frequency-selective mono estimate using a 1,024-frame overlap-add transform and a left/right difference test. Both damage centered instruments. The other approaches subtract an estimated vocal from a time-aligned original. At full volume the DSP returns the delayed original. The experimental live renderer also applies a safety ceiling.

### Apple voice isolation on macOS

The lab hosts Apple's installed **AUSoundIsolation** Audio Unit with 44.1 kHz stereo float input and output. It prefers **High Quality Voice** on macOS 15 or later when built with a matching SDK and falls back to **Voice** if the high-quality setting or model fails to initialize or render during warm-up. The worker warms the unit with silence before starting the tap and disposes of it when playback ends. The lab ships no Apple model files.

The Audio Unit isolates the voice at +100% wet. The slider subtracts an adjustable amount of that stereo estimate from the original, delayed by the Audio Unit latency plus one fixed 441-frame render block. At 100% vocal volume the DSP returns the delayed original. On macOS 27.2.1 the reported wet/dry range was −100 to +100. The native −100 setting gave the same backing SDR on both clips to two decimal places, so the slider uses explicit subtraction across all supported systems.

Offline measurements on an Apple M2 MacBook Air running macOS 27.2.1 (26B131), using the bundled FLAC mixes. This Mac's FFmpeg lacks Flite. The backing was regenerated with [songs.py](songs.py) with the vocal synthesizer bypassed, then subtracted from each FLAC to recover its vocal reference. The instrumental intro agreed within one 16-bit PCM step and the Center mask scores match the full-stem benchmark above. The numbers use the same three [quality metrics](bench.py) at 0% vocals.

| Processor | Glass | Paper |
|---|---:|---:|
| Center mask | 17.75 / 89.07 / 10.62 | 5.45 / 84.06 / 4.68 |
| Apple High Quality Voice | 14.04 / 96.10 / 9.25 | 12.07 / 95.51 / 8.76 |
| Apple Voice | 7.58 / 97.36 / 6.29 | 8.21 / 97.62 / 7.30 |

| Processor | p50 / p95 / max per 10 ms packet (ms) | Processing time / audio time | Total DSP delay |
|---|---:|---:|---:|
| Center mask | 0.039 / 0.043 / 0.111 | 0.0035 | 23.22 ms |
| Apple High Quality Voice | 0.019 / 1.273 / 1.631 | 0.0323 | 142.59 ms |
| Apple Voice | 0.070 / 0.652 / 0.725 | 0.0321 | 86.42 ms |

The Audio Unit's dry path reproduced each input channel exactly at lags of 5,847 frames (high quality) and 3,370 frames (standard), matching the rounded latency property. Cross-correlation against the recovered vocal stems found the same alignment for the isolated output. The high-quality unit also rendered at 32, 48 and 96 kHz in the offline probe. At 44.1 kHz it accepted single-frame renders through the reported 1,156-frame limit in the tested sizes. Output could differ when native render boundaries changed, so the lab feeds it a fixed 441-frame block and accepts arbitrary caller packet sizes.

Both Apple models retained more backing amplitude than Center mask on these clips. High Quality Voice removed more vocal than Voice on both and had higher backing SDR than Center mask on Paper. Center mask had higher SDR and vocal drop on Glass. The generated voices may behave differently from real singers. Timings include packet assembly and inference and exclude initialization, the tap, resampling and speaker I/O. Real playback adds buffering and device latency. The Mac playback, player handoff and recovery checks below still need hardware verification.

## Cost and licensing

The table uses the lighter repeat run. Processing time includes packet assembly and inference with state preserved, excluding model load, device I/O and file generation. Peak working set includes the Python worker, input fixtures and allocation overhead. CPU is CPU seconds per second of music times 100, expressed relative to one core. The Windows GPU Engine running-time counter reported **0 ms per worker** across all five CPU paths. No GPU acceleration was benchmarked. Delay is the signal alignment delay in our implementation. Hardware, packet acquisition, buffering and computation add to it.

| Processor | Delay | p95 per 10 ms packet | Wall time / audio time | CPU | Peak MiB | Weights download |
|---|---:|---:|---:|---:|---:|---:|
| Center cancellation | 0 ms | 0.021 ms | 0.0014 | 0.16% | 84.5 | None |
| Stereo center mask | 23.22 ms | 0.141 ms | 0.0079 | 0.80% | 84.9 | None |
| StemgenRT specialist | 5.81 ms | 3.715 ms | 0.2747 | 27.01% | 170.9 | 31,946,241 B |
| StemgenRT Balanced | 5.78 ms | 21.658 ms | 1.6073 | 157.38% | 193.6 | 32,081,599 B |
| HarmoChrono INT8 | 52.67 ms | 21.853 ms | 1.4076 | 249.98% | 180.6 | 16,441,156 B |

The machine was shared and some browser tests overlapped. Under heavier load the specialist's p95 reached 10.24 ms, Balanced needed 6.46 seconds per second of music and HarmoChrono 3.07. The last two stay offline. An additional 350-hop Paper test with HarmoChrono at 1, 2, 4 and 6 threads gave mean times of 13.17, 12.20, 10.62 and 14.46 ms. Even four threads missed 237 of 350 deadlines. These numbers apply to this host and these runtimes.

- Center methods use original MIT code and the repo's NumPy. There are no weights. SoundFile's Windows wheel for FLAC playback was about 1 MB.
- Axel Delafosse / StemgenRT has [MIT source](https://github.com/sweetspotsoundsystem/StemgenRT-5.8/blob/5f96a7ae20bd83e1c179832a468c0c82e36b2842/LICENSE) and [CC BY-NC-SA 4.0 weights with training-data caveats](https://github.com/sweetspotsoundsystem/StemgenRT-5.8/blob/5f96a7ae20bd83e1c179832a468c0c82e36b2842/WEIGHTS-LICENSE.md). The [v0.7 Independent](https://github.com/sweetspotsoundsystem/StemgenRT-5.8/releases/tag/v0.7.0) vocals-only subgraph is extracted locally into memory, about 11 MB. [v0.9 Balanced](https://github.com/sweetspotsoundsystem/StemgenRT-5.8/releases/tag/v0.9.0) uses the full graph. Both use one inference thread, 128-frame hops and the [streaming state contract](https://github.com/sweetspotsoundsystem/StemgenRT-5.8/blob/main/models/README.md).
- VoVanPhuc / HarmoChrono 1.2 has [Apache-2.0 code](https://github.com/vovanphuc/HarmoChrono/blob/v1.2.0/LICENSE) and [CC BY-NC-SA 4.0 v1.2 weights](https://huggingface.co/VoVanPhuc/HarmoChrono/tree/e0666b8b36289b00f3f43ab5ababab449771d518). We resampled both references to 48 kHz before timing, used the native 480-frame API with two threads and verified the 2,528-frame delay with an impulse.
- Weights stay out of git and installers. These noncommercial grants are a distribution constraint for an MIT app. The extra CPU runtime wheel measured 16.7 MB, ONNX graph tools 3.1 MB and HarmoChrono 56 kB, excluding transitive dependencies. [models.py](models.py) pins file sizes and SHA-256 values.

## What the demo reuses

The live neural path runs the existing StemgenRT Independent vocal model with ONNX Runtime. The lab reuses Afterglow's Windows package identification and the system's WASAPI capture and playback APIs. [Apple Music Sing's device list](https://support.apple.com/en-us/127940) does not include Windows.

[Tune-Love's session management](https://github.com/YlZHE/Tune-Love/blob/a20a55ee31ebe93cec32ba1a246cca7464dc7669/devocal/engine/src/holder.rs) and [rendering code](https://github.com/YlZHE/Tune-Love/blob/a20a55ee31ebe93cec32ba1a246cca7464dc7669/devocal/engine/src/audio/render.rs) are useful references for a similar Windows application. It tracks changing sessions, adjusts buffering and distinguishes short queues from confirmed dropouts. Its [GPLv3 source](https://github.com/YlZHE/Tune-Love/blob/a20a55ee31ebe93cec32ba1a246cca7464dc7669/LICENSE) stays outside this MIT worktree. The lab uses a smaller fixed buffer and conservatively stops on repeated empty queues.

## Windows signal path

The existing [loopback source](../../afterglow/platform/windows/audio.py) captures the default mix in mono. Replaying it would include other apps and could recapture our own output. The lab instead uses [Microsoft's process-loopback interface](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/) on the render-session PID with include-tree mode. The demo renderer is outside that tree. This is process isolation, not a guarantee that a player only has one stream.

The probe plays quiet generated tones from two processes, targets one, and compares that process tap with the endpoint in RAM. The observation of the endpoint mix is **probe only**. No live code has a file recorder or sends PCM to a server. The benchmark writer has no player or capture input. Run in a quiet room with low volume. The probe kills only its own test processes.

```powershell
.venv\Scripts\python -m tools.vocals.probe --speaker Realtek
.venv\Scripts\python -m tools.vocals.probe --speaker Realtek --failure guard
.venv\Scripts\python -m tools.vocals.probe --speaker Realtek --failure both
.venv\Scripts\python -m tools.vocals.probe --speaker Realtek --method mask
.venv\Scripts\python -m tools.vocals.probe --speaker Realtek --method specialist --level 0.5
```

Omit `--speaker Realtek` for the default device. Realtek was selected directly. This PC already used VB-Cable as its default. No driver was installed and no app was reassigned.

- On both devices, setting the generated player's **session mute** to true produced zero samples in the process tap. Unmuting restored them. Master and channel gains of zero also killed capture. The demo never toggles these mute switches.
- A separate [per-channel session control](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nn-audioclient-ichannelaudiovolume) at 10⁻⁹ (−180 dB) gave practical silence while preserving the tiny floating-point signal. On Realtek the original 800 Hz center amplitude was 0.001997 at the tap, then 1.997 × 10⁻¹². The unrelated 2,300 Hz tone stayed at about 0.0022 on the endpoint and below 0.000005 at the untrimmed tap. With cancellation, the endpoint center fell from 0.00511 to 0.00000172 and the 1,600 Hz side remained at 0.00260. No sustained feedback was observed. There is a mathematically nonzero dry path.
- With the initial 20 ms startup buffer, approximate incremental delays from repeated side markers were **51–62 ms** for cancellation, **95 ms** for the mask and **68 ms** for the specialist at half level in representative Realtek runs. A loaded cancellation run reached 131 ms. Markers compare the change in relative position between independent process and endpoint buffers, modulo 500 ms. Packet boundaries, discontinuities and independent clock drift limit accuracy. The observation recorder reported gaps while waiting for processes to start. These are software estimates. The actual render loop saw occasional empty queues under load.
- At 0%, the specialist also removed the artificial side tone. Offline replay reproduced it, with amplitude falling from 0.00150 to 0.000021. At 50%, the live endpoint retained roughly half of each tone and the unrelated tone remained unchanged. Do not interpret this as proof of musical transparency.

### Live Apple Music check

Windows identified one active stereo session owned by Apple Music's `AMPLibraryAgent.exe` helper. A four-second process tap returned distinct left and right channels without a capture gap. In a second run, the StemgenRT specialist processed 661,500 frames at 44.1 kHz with its vocal slider at 0%. All 1,500 packets produced finite output. There were no capture gaps. Each 10 ms packet finished within its processing budget, with a median of 2.78 ms, p95 of 3.77 ms and maximum of 9.96 ms.

These first two checks discarded the processed audio in memory and left playback unchanged. The timings exclude rendering.

### Playing the processed mix

The first two attempts to render the specialist's output stopped automatically after about one second under full CPU load. The original session recovered both times. With Windows [multimedia scheduling](https://learn.microsoft.com/en-us/windows/win32/api/avrt/nf-avrt-avsetmmthreadcharacteristicsw) on the processing thread, two short capture-only trials met all deadlines and a trial between them without it missed 11. Scheduling alone left too little audio queued. A zero [WASAPI padding](https://learn.microsoft.com/en-us/windows/win32/coreaudio/rendering-a-stream) reading counts as an empty queue here, even if the new packet reaches the device in time.

The demo now requests the Windows Audio scheduling profile only during output and primes the renderer with 40 ms of audio instead of 20 ms, subject to device capacity. That trades up to 20 ms of extra startup buffering for tolerance to scheduling delays. With this change, a quiet generated Paper trial ran 601 packets with zero capture gaps and zero empty queues on the same endpoint.

- Apple Music was playing through the existing VB-Cable device. The specialist at 0% ran for **1,001 and 801 ten-millisecond packets** at 100% overall CPU utilization. Neither run had a reported capture gap or empty render queue. Both restored the original gains, session volume and mute state. An independent process held a backup session handle during these tests and did not need to intervene.
- The first run's raw correlation check could not reliably match the second half. The repeat matched stereo samples by normalized cross-correlation, using an 800 ms window in each second. Across all eight windows, the endpoint matched the rendered signal at **0.9974–0.9999**, versus **0.8557–0.9238** for the original at the same alignment. The offset stayed constant. Correlation with native playback immediately after the handoff was lower (0.77), so a separate passive check verified normal playback twice at over 0.9999. Only aggregate measurements were kept.
- Comparing packet arrival times at the process tap and endpoint with native playback gave an approximate **64–69 ms** extra delay. Buffer timing and the shared endpoint limit accuracy. This is evidence that the processed mix reached Windows. There was no acoustic listening test, no verified downstream speaker path and no isolated vocal reference for the live music. No conclusion about vocal reduction in dB on the actual song follows from correlation.

### Crash behavior and remaining risks

The demo checks for signal before touching the player. A standalone guard opens the same session instance, locks a one-byte recovery marker keyed by a hash of the device and stable session identifier, then applies both channel gains together using [SetAllVolumes](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-ichannelaudiovolume-setallvolumes). There is a brief handover gap while old samples drain. The receiver drops the initial transition, rejects nonfinite and oversized packets **before** compensation, checks session gains and activity, limits output and stops on loss of signal or repeated dropouts. Gain and mute in Windows Volume Mixer remain the player's own.

The worker closes the renderer before normal restoration. The guard watches a pipe and a 1.5 s heartbeat. Both processes can retry restoration, only on channels still set to the exact trim. In the final Realtek probes, killing the worker restored the mixer levels in **45 ms**, and killing the guard restored them in **11 ms**. The subsequent endpoint observation confirmed the dry signal returned. A combined kill passed the explicit recovery test with the source still active. That test immediately invokes the recovery routine. Without a survivor the original can remain effectively silent until it runs. Windows can persist channel levels across restarts. An unavailable device, hung audio service, lost marker or changed session identity can also defeat restoration.

This high compensation factor depends on a specific Windows mixing path. An unexpected very quiet stream from another child of the player could pass the amplitude check. Session changes, unusual effects, driver precision and hard kills during handover need more testing. **Do not ship this path on the current evidence.** Test end-to-end playback in Apple Music and Spotify separately, with pause, seek, output switch, helper restart, volume changes, sleep, loss of signal and a long glitch-counted run. Check ordinary playable and protected content. [Windows may restrict protected loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording). If captured audio is unavailable, keep native playback.

If true digital silence is mandatory, a dedicated unused, unmonitored sink is an alternative experiment. A PC without one would need a virtual device such as [VB-Cable](https://vb-audio.com/Cable/), installed as administrator with a reboot. Route just the player to CABLE Input, disable monitoring of CABLE Output, and render the processed mix to physical speakers. A persisted per-app route creates its own crash recovery problem. This fallback was neither installed nor automated here.

## Keeping lyrics and lights together

This is a plan for integration after the audio path qualifies. The one simulated timing check in [the lab tests](../../tests/test_vocal_removal.py) exercises the existing PositionClock, Analyzer and lights Beat with synthetic kicks. No physical lamps or live lyric display were measured.

1. Preserve the raw [player clock](../../afterglow/clock.py), seek controls and the v1 message meanings. Estimate additional presentation delay D from timestamped capture, DSP alignment and render position relative to native playback. Timestamp the outgoing stream and validate D with markers. A hard-coded value from this machine will drift.
2. Evaluate the lyric position using the clock at now − D, or subtract D × rate while on a continuous segment. Keep [the built-in lead](../../web/shared/client.js) and user and song offsets intact. Flush queued audio, state and old timeline segments on seek, track switch and device changes. Hold pause only after buffered sound drains. Reset D on bypass, crash or stop.
3. Send the selected, unattenuated original to [Analyzer](../../afterglow/audio.py) in memory before removing vocals. Center cancellation can remove the kick and collapse to silence in mono. Delay the level, spectrum and fallback onsets to presentation time. Advance the predicted beat's **target time** by D before feeding both screens and [lights](../../afterglow/lights/show.py). Keep the providers' existing command leads, including Hue's 100 ms. If analysis instead sees what is already leaving the output, do not add D again.
4. Measure lyric onset and lamp error against emitted clicks after long playback, Bluetooth changes, seeks and abrupt bypass. Do not write user audio. A generated-only hardware test can use a photodiode and microphone.

## macOS signal path and remaining hardware tests

The [native helper](mac/tap.mm) follows [Apple's tap API](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps) and uses a tap-only aggregate like [Chromium's implementation](https://github.com/chromium/chromium/blob/main/media/audio/mac/catap_audio_input_stream.mm). Launch Services starts the helper as its own app with `NSAudioCaptureUsageDescription`, following the [existing Afterglow permission approach](../../electron/lib/audiohelper.js). The normal Electron capture supplies mono system audio, so the lab keeps it out of the playback path.

1. Enumerate active Core Audio output objects for `com.apple.Music`, `com.spotify.client` or Spotify's named helpers. Refuse missing players, ambiguous devices and unknown helpers. A private [inclusive stereo mixdown](https://developer.apple.com/documentation/coreaudio/catapdescription/init(stereomixdownofprocesses:)) keeps other apps and the renderer outside the tap. Confirm a signal with the original audible, then destroy that first tap.
2. Start a local PortAudio output stream. Check the actual output used by the Python process against the player's device before allowing [mutedWhenTapped](https://developer.apple.com/documentation/coreaudio/catapmutebehavior/mutedwhentapped). Recheck the player, output and sample rate while streaming. The HAL callback only copies stereo floats into a bounded ring. The helper sends 10 ms packets over a private Unix socket. The [Python worker](macos.py) converts 48 kHz to 44.1 kHz with streaming SoXR when needed, runs the shared separator and buffers at least 40 ms before its first write.
3. Each packet needs an acknowledgement. A timeout, lost controller, overflow, change in route or loss of signal stops the session. Cleanup stops device I/O and destroys the IOProc, aggregate and tap. A three-second alarm limits a stuck helper during the muted phase. Sudden termination relies on Core Audio releasing the private tap.

**Still requires real Macs.** Verify permission grant, denial and revocation, actual Music and Spotify helper identities, protected tracks, dry-signal suppression, isolation, dropout counts and delay at 44.1/48 kHz. Test headphone switches, Bluetooth, AirPlay, sleep, pause, seek, helper respawns, long-run clock drift and repeated stops. Kill the helper and UI separately and together, stall inference and restart Core Audio. Confirm the original sound returns every time. Test Intel and Apple silicon separately. The shipped Mac media adapter still follows Music only. Spotify metadata, presentation timestamps, lyric offsets and physical lights need a future integration pass.

## Verification on this worktree

- On Windows, Python passed 1,324 tests with five skips and one failure in the existing Windows volume worker timing test. That case passed on the focused rerun of the volume and vocal suites (57 passed, one Mac-only skip). All 19 Windows lab cases and 18 portable Mac cases passed. The shared JavaScript tests passed 1,167 cases and Electron passed 729.
- On the M2 MacBook Air, Python passed 1,296 tests, including all 42 vocal lab tests, with 15 skips. The Mac tests built and signed the arm64 tap helper, exercised the stereo ring and hosted the Audio Unit offline. GUI playback, physical output, live capture, permissions and handoff were not exercised.
- Both lyric latency suites passed across six views. All 15 frame-rate checks passed. These exercise the existing app without the standalone audio delay.
- The visual suite still has **302 screenshot failures** across 423 cases, including 208 missing references and 94 differences. The other 121 cases passed, including a retry after a mock startup timeout. No web code or reference images were changed.
- Ran short performance smoke checks for the backend, views, soak, multi-window, app and startup modes. The stock mock offered no display matching this PC. For startup and app measurements only, the mock primary display was temporarily set to 1920 × 1080 and restored afterwards. These checks do not establish long-session stability.
