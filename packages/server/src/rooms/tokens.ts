import { randomBytes, timingSafeEqual } from 'node:crypto';

/** 32 characters with no look-alikes (no 0/O, 1/I); 32 divides 256, so byte → char is unbiased. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** 32⁵ ≈ 33.5 M codes; with resolve rate-limited, guessing a live code is impractical. */
export const ROOM_CODE_LENGTH = 5;

/** Random base64url token; 16 bytes = 128 bits = 22 characters. */
export function randomToken(bytes = 16): string {
  return randomBytes(bytes).toString('base64url');
}

export function randomCode(length = ROOM_CODE_LENGTH): string {
  let code = '';
  for (const byte of randomBytes(length))
    code += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length] ?? '';
  return code;
}

/** What people type: "k7q-x2", "K7QX 2" → "K7QX2". */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Constant-time string comparison for secrets. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
