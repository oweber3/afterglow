// AudioWorklet: collects the captured system audio into blocks of BLOCK
// mono samples and posts each block (an ArrayBuffer, transferred) to the page.
const BLOCK = 512; // 10.7 ms at 48 kHz: small, so the backend's 30 Hz ticks rarely find nothing new

class BlockTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(BLOCK);
    this.n = 0;
  }

  process(inputs) {
    const chans = inputs[0];
    if (!chans || chans.length === 0) return true;
    const len = chans[0].length;
    for (let i = 0; i < len; i++) {
      let v = 0;
      for (let c = 0; c < chans.length; c++) v += chans[c][i];
      this.buf[this.n++] = v / chans.length;
      if (this.n === BLOCK) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Float32Array(BLOCK);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('afterglow-block-tap', BlockTap);
