import { AudioFrame } from '@livekit/rtc-node';

/**
 * Buffers arbitrary incoming PCM byte chunks (which may arrive split on odd byte boundaries
 * over WebSockets) and emits strictly 16-bit sample-aligned mono/multi-channel AudioFrames
 * of fixed frame duration (default 20ms) to eliminate clicks, pops, and framing glitches.
 */
export class PcmFrameBuffer {
  private readonly sampleRate: number;
  private readonly numChannels: number;
  private readonly frameByteSize: number;
  private remainder: Buffer = Buffer.alloc(0);

  constructor(sampleRate = 24_000, numChannels = 1, frameDurationMs = 20) {
    this.sampleRate = sampleRate;
    this.numChannels = numChannels;
    const samplesPerChannel = Math.max(1, Math.round((sampleRate * frameDurationMs) / 1000));
    this.frameByteSize = samplesPerChannel * numChannels * 2; // 16-bit PCM = 2 bytes/sample
  }

  public push(chunk: Buffer): AudioFrame[] {
    if (chunk.length === 0) {
      return [];
    }
    const combined = this.remainder.length > 0 ? Buffer.concat([this.remainder, chunk]) : chunk;
    const frames: AudioFrame[] = [];
    let offset = 0;

    while (offset + this.frameByteSize <= combined.length) {
      const slice = combined.subarray(offset, offset + this.frameByteSize);
      frames.push(this.bufferToAudioFrame(slice));
      offset += this.frameByteSize;
    }

    this.remainder = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
    return frames;
  }

  /**
   * Flushes any trailing partial frame (zero-padded to a clean 16-bit sample boundary) at end-of-turn.
   */
  public flush(): AudioFrame | null {
    if (this.remainder.length === 0) {
      return null;
    }
    const alignedBytes =
      this.remainder.length % (2 * this.numChannels) === 0
        ? this.remainder
        : Buffer.concat([
            this.remainder,
            Buffer.alloc(2 * this.numChannels - (this.remainder.length % (2 * this.numChannels))),
          ]);
    this.remainder = Buffer.alloc(0);
    return this.bufferToAudioFrame(alignedBytes);
  }

  public clear(): void {
    this.remainder = Buffer.alloc(0);
  }

  public get bufferedBytes(): number {
    return this.remainder.length;
  }

  private bufferToAudioFrame(buf: Buffer): AudioFrame {
    const sampleCount = Math.floor(buf.length / 2);
    const int16 = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      int16[i] = buf.readInt16LE(i * 2);
    }
    const samplesPerChannel = Math.floor(sampleCount / this.numChannels);
    return new AudioFrame(int16, this.sampleRate, this.numChannels, samplesPerChannel);
  }
}
