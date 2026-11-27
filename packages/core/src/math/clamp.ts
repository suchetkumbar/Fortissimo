/**
 * Limits `value` to `[min, max]`. A NaN value passes through unchanged so upstream bugs stay visible;
 * an inverted or NaN range is a programming error and throws.
 */
export function clamp(value: number, min: number, max: number): number {
  if (!(min <= max)) {
    throw new RangeError(`clamp: invalid range [${String(min)}, ${String(max)}]`);
  }
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
