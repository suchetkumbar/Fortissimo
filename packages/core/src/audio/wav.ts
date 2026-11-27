/** Minimal WAV (RIFF) encoder/decoder for fixtures, tests and offline analysis. */

export interface PcmAudio {
  readonly sampleRateHz: number;
  /** One array per channel, samples in [-1, 1]. */
  readonly channels: readonly Float32Array[];
}

export type WavEncodeFormat = 'pcm16' | 'float32';
export type WavFormat = WavEncodeFormat | 'pcm24';

export interface DecodedWav extends PcmAudio {
  readonly format: WavFormat;
}

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;
/** Symmetric full scale, so +1 and −1 map to equal magnitudes. */
const PCM16_SCALE = 32_767;
const PCM24_SCALE = 8_388_607;

function frameCount(audio: PcmAudio): number {
  const first = audio.channels[0];
  if (first === undefined) throw new RangeError('encodeWav: need at least one channel');
  for (const channel of audio.channels) {
    if (channel.length !== first.length) {
      throw new RangeError('encodeWav: all channels must have the same length');
    }
  }
  return first.length;
}

export function encodeWav(audio: PcmAudio, format: WavEncodeFormat = 'pcm16'): Uint8Array {
  const frames = frameCount(audio);
  const channelCount = audio.channels.length;
  const bytesPerSample = format === 'pcm16' ? 2 : 4;
  const dataBytes = frames * channelCount * bytesPerSample;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };

  ascii(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format === 'pcm16' ? FORMAT_PCM : FORMAT_FLOAT, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, audio.sampleRateHz, true);
  view.setUint32(28, audio.sampleRateHz * channelCount * bytesPerSample, true);
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    for (const channel of audio.channels) {
      const sample = channel[i] ?? 0;
      if (format === 'pcm16') {
        const clipped = Math.max(-1, Math.min(1, sample));
        view.setInt16(offset, Math.round(clipped * PCM16_SCALE), true);
      } else {
        view.setFloat32(offset, sample, true);
      }
      offset += bytesPerSample;
    }
  }
  return bytes;
}

interface FmtChunk {
  readonly formatTag: number;
  readonly channelCount: number;
  readonly sampleRateHz: number;
  readonly bitsPerSample: number;
}

function readFmt(view: DataView, offset: number): FmtChunk {
  let formatTag = view.getUint16(offset, true);
  const bitsPerSample = view.getUint16(offset + 14, true);
  if (formatTag === FORMAT_EXTENSIBLE) {
    // The first two bytes of the sub-format GUID carry the real format tag.
    formatTag = view.getUint16(offset + 24, true);
  }
  return {
    formatTag,
    channelCount: view.getUint16(offset + 2, true),
    sampleRateHz: view.getUint32(offset + 4, true),
    bitsPerSample,
  };
}

function sampleFormat(fmt: FmtChunk): WavFormat {
  if (fmt.formatTag === FORMAT_PCM && fmt.bitsPerSample === 16) return 'pcm16';
  if (fmt.formatTag === FORMAT_PCM && fmt.bitsPerSample === 24) return 'pcm24';
  if (fmt.formatTag === FORMAT_FLOAT && fmt.bitsPerSample === 32) return 'float32';
  throw new RangeError(
    `decodeWav: unsupported format tag ${String(fmt.formatTag)} at ${String(fmt.bitsPerSample)} bits`,
  );
}

export function decodeWav(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) =>
    offset + 4 <= bytes.length ? String.fromCharCode(...bytes.subarray(offset, offset + 4)) : '';
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new RangeError('decodeWav: not a RIFF/WAVE file');

  let fmt: FmtChunk | undefined;
  let dataOffset = -1;
  let dataBytes = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') fmt = readFmt(view, body);
    if (id === 'data') {
      dataOffset = body;
      // Streaming writers may leave the size unset or too large; trust the file length.
      dataBytes = Math.min(size, bytes.length - body);
      break;
    }
    offset = body + size + (size % 2); // chunks are padded to even sizes
  }
  if (fmt === undefined) throw new RangeError('decodeWav: missing fmt chunk');
  if (dataOffset < 0) throw new RangeError('decodeWav: missing data chunk');

  const format = sampleFormat(fmt);
  const bytesPerSample = fmt.bitsPerSample / 8;
  const frames = Math.floor(dataBytes / (bytesPerSample * fmt.channelCount));
  const channels = Array.from({ length: fmt.channelCount }, () => new Float32Array(frames));
  let offset = dataOffset;
  for (let i = 0; i < frames; i += 1) {
    for (const channel of channels) {
      let value: number;
      if (format === 'pcm16') {
        value = view.getInt16(offset, true) / PCM16_SCALE;
      } else if (format === 'pcm24') {
        const raw =
          view.getUint8(offset) |
          (view.getUint8(offset + 1) << 8) |
          (view.getUint8(offset + 2) << 16);
        value = (raw >= 0x800000 ? raw - 0x1000000 : raw) / PCM24_SCALE;
      } else {
        value = view.getFloat32(offset, true);
      }
      channel[i] = value;
      offset += bytesPerSample;
    }
  }
  return { sampleRateHz: fmt.sampleRateHz, channels, format };
}
