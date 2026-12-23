/**
 * What the microphone hears, taken on the sound's own thread (`Microphone`, beside this file):
 * one channel, in blocks, each with the time on the context's clock at which it begins.
 */
const BLOCK = 1024

class KitionMicrophone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(BLOCK)
    this.filled = 0
    this.at = 0
    this.open = true
    this.port.onmessage = () => {
      this.open = false
    }
  }

  process([[heard]], [[out]]) {
    // Nothing while the microphone gives nothing: the blocks after it are at their time all the same.
    const frames = heard?.length ?? out.length
    for (let from = 0; from < frames; ) {
      if (this.filled === 0) this.at = currentTime + from / sampleRate
      const count = Math.min(frames - from, BLOCK - this.filled)
      if (heard) this.block.set(heard.subarray(from, from + count), this.filled)
      this.filled += count
      from += count
      if (this.filled < BLOCK) continue
      this.port.postMessage({ at: this.at, samples: this.block }, [this.block.buffer])
      this.block = new Float32Array(BLOCK)
      this.filled = 0
    }
    return this.open
  }
}

registerProcessor('kition-microphone', KitionMicrophone)
