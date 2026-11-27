import { describe, expect, it } from 'vitest';
import { decodeWav, encodeWav } from './wav.ts';

/** ASCII text to byte values (test data only contains ASCII). */
const asciiCodes = (text: string) =>
  Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

describe('encodeWav', () => {
  it('writes a canonical 16-bit PCM header', () => {
    const bytes = encodeWav({ sampleRateHz: 48_000, channels: [new Float32Array(10)] });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(ascii(bytes, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(ascii(bytes, 8, 4)).toBe('WAVE');
    expect(ascii(bytes, 12, 4)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // channels
    expect(view.getUint32(24, true)).toBe(48_000);
    expect(view.getUint32(28, true)).toBe(96_000); // byte rate
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(bytes, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(20);
    expect(bytes.length).toBe(44 + 20);
  });

  it('clips out-of-range samples instead of wrapping', () => {
    const decoded = decodeWav(
      encodeWav({ sampleRateHz: 8_000, channels: [Float32Array.from([2, -2, 1, -1])] }),
    );
    expect(Array.from(decoded.channels[0] ?? [])).toEqual([1, -1, 1, -1]);
  });

  it('rejects channels of different lengths', () => {
    expect(() =>
      encodeWav({ sampleRateHz: 8_000, channels: [new Float32Array(3), new Float32Array(4)] }),
    ).toThrow(RangeError);
  });
});

describe('decodeWav', () => {
  const stereo = {
    sampleRateHz: 44_100,
    channels: [Float32Array.from([0, 0.5, -0.5, 0.25]), Float32Array.from([0.1, -0.1, 0.9, -0.9])],
  };

  it('round-trips 16-bit PCM within half a quantization step', () => {
    const decoded = decodeWav(encodeWav(stereo, 'pcm16'));
    expect(decoded.sampleRateHz).toBe(44_100);
    expect(decoded.format).toBe('pcm16');
    decoded.channels.forEach((channel, c) => {
      channel.forEach((v, i) => {
        expect(Math.abs(v - (stereo.channels[c]?.[i] ?? 0))).toBeLessThanOrEqual(
          0.5 / 32_767 + 1e-9,
        );
      });
    });
  });

  it('round-trips 32-bit float exactly', () => {
    const decoded = decodeWav(encodeWav(stereo, 'float32'));
    expect(decoded.format).toBe('float32');
    expect(decoded.channels).toEqual(stereo.channels);
  });

  it('skips unknown chunks, including odd-sized ones with a pad byte', () => {
    const plain = encodeWav({ sampleRateHz: 8_000, channels: [Float32Array.from([0.5, -0.5])] });
    // Insert a 3-byte "junk" chunk (+1 pad byte) between fmt and data, as other tools do.
    const junk = Uint8Array.from(asciiCodes('junk').concat([3, 0, 0, 0, 1, 2, 3, 0]));
    const withJunk = new Uint8Array(plain.length + junk.length);
    withJunk.set(plain.subarray(0, 36), 0);
    withJunk.set(junk, 36);
    withJunk.set(plain.subarray(36), 36 + junk.length);
    new DataView(withJunk.buffer).setUint32(4, withJunk.length - 8, true);
    const decoded = decodeWav(withJunk);
    expect(decoded.channels[0]?.length).toBe(2);
    expect(decoded.channels[0]?.[0]).toBeCloseTo(0.5, 4);
  });

  it('reads WAVE_FORMAT_EXTENSIBLE and 24-bit PCM', () => {
    // 1 channel, 2 frames, 24-bit, extensible with the PCM sub-format GUID
    const bytes = new Uint8Array(68 + 6);
    const view = new DataView(bytes.buffer);
    const put = (offset: number, text: string) => {
      asciiCodes(text).forEach((code, i) => {
        view.setUint8(offset + i, code);
      });
    };
    put(0, 'RIFF');
    view.setUint32(4, bytes.length - 8, true);
    put(8, 'WAVE');
    put(12, 'fmt ');
    view.setUint32(16, 40, true);
    view.setUint16(20, 0xfffe, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 16_000, true);
    view.setUint32(28, 48_000, true);
    view.setUint16(32, 3, true);
    view.setUint16(34, 24, true);
    view.setUint16(36, 22, true);
    view.setUint16(38, 24, true);
    view.setUint32(40, 4, true);
    view.setUint16(44, 1, true); // sub-format: PCM
    put(60, 'data');
    view.setUint32(64, 6, true);
    // +0.5 and −0.5 in 24-bit little endian
    bytes.set([0x00, 0x00, 0x40, 0x00, 0x00, 0xc0], 68);
    const decoded = decodeWav(bytes);
    expect(decoded.format).toBe('pcm24');
    expect(decoded.sampleRateHz).toBe(16_000);
    expect(decoded.channels[0]?.[0]).toBeCloseTo(0.5, 6);
    expect(decoded.channels[0]?.[1]).toBeCloseTo(-0.5, 6);
  });

  it('rejects files that are not WAV', () => {
    expect(() => decodeWav(new Uint8Array(12))).toThrow(/RIFF/);
    expect(() => decodeWav(Uint8Array.from(asciiCodes('RIFF\0\0\0\0WAVE')))).toThrow(/fmt/);
  });
});
