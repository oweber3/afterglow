// Captures system audio (Electron's loopback, see ../index.js) and hands it to
// the main process in blocks of float32 mono samples at 48 kHz.
//
// Reports a state through window.afterglowAudio.state():
//   "capturing"  samples are flowing
//   "denied"     macOS refused (the audio track arrives already ended, or the
//                request was refused): no samples will ever come
//   "failed"     anything else went wrong, or the track ended later
const SAMPLE_RATE = 48000;
const bridge = window.afterglowAudio;

async function main() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true, // required by getDisplayMedia; the main process gives this window's own frame and it is stopped at once
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
    });
  } catch (err) {
    bridge.log(`getDisplayMedia: ${err.name}: ${err.message}`);
    bridge.state(err.name === 'NotAllowedError' ? 'denied' : 'failed');
    return;
  }
  for (const t of stream.getVideoTracks()) t.stop();
  const track = stream.getAudioTracks()[0];
  if (!track || track.readyState === 'ended') {
    // What macOS does when the System Audio Recording permission is missing.
    bridge.state('denied');
    return;
  }
  track.addEventListener('ended', () => bridge.state('failed'));

  const ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
  await ctx.audioWorklet.addModule('worklet.js');
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  // No outputs: nothing is played back, the node only taps the input.
  const tap = new AudioWorkletNode(ctx, 'afterglow-block-tap', { numberOfInputs: 1, numberOfOutputs: 0 });
  let first = true;
  tap.port.onmessage = (ev) => {
    if (first) {
      first = false;
      bridge.state('capturing');
    }
    bridge.samples(ev.data);
  };
  src.connect(tap);
  if (ctx.state !== 'running') await ctx.resume();
  const s = track.getSettings();
  bridge.log(`loopback track: ${s.sampleRate || '?'} Hz, ${s.channelCount || '?'} ch; context ${ctx.sampleRate} Hz, ` +
    `base latency ${Math.round((ctx.baseLatency || 0) * 1000)} ms`);
}

main().catch((err) => {
  bridge.log(`capture: ${err.name}: ${err.message}`);
  bridge.state('failed');
});
