/**
 * Tukey (tapered cosine) window: flat in the middle, cosine tapers covering `alpha` of the length
 * in total. alpha 0 is rectangular, alpha 1 is Hann.
 */
export function tukeyWindow(length: number, alpha: number): Float32Array {
  if (!(alpha >= 0 && alpha <= 1)) throw new RangeError(`tukeyWindow: alpha must be in [0, 1]`);
  const w = new Float32Array(length);
  if (length === 1) {
    w[0] = 1;
    return w;
  }
  for (let n = 0; n < length; n += 1) {
    const x = n / (length - 1);
    if (alpha === 0) {
      w[n] = 1;
    } else if (x < alpha / 2) {
      w[n] = 0.5 * (1 - Math.cos((2 * Math.PI * x) / alpha));
    } else if (x > 1 - alpha / 2) {
      w[n] = 0.5 * (1 - Math.cos((2 * Math.PI * (1 - x)) / alpha));
    } else {
      w[n] = 1;
    }
  }
  return w;
}
