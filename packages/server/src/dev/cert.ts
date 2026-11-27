import type { NetworkInterfaceInfo } from 'node:os';
import { generate } from 'selfsigned';

/**
 * Development TLS: a small local CA plus a leaf certificate for this machine.
 * Installing the CA on a phone once removes browser warnings; the leaf can be re-issued whenever the
 * LAN address changes without touching the phone again.
 */

export interface SubjectAltNames {
  readonly dnsNames: readonly string[];
  readonly ipAddresses: readonly string[];
}

export interface PemPair {
  readonly cert: string;
  readonly key: string;
}

const DAY_MS = 86_400_000;
/** Apple rejects TLS leaf certificates valid for more than 398 days. */
const LEAF_LIFETIME_DAYS = 397;
const CA_LIFETIME_DAYS = 5 * 365;
/** Back-date certificates slightly so devices with a clock running behind still accept them. */
const BACKDATE_MS = 60 * 60 * 1000;

/** Names and addresses a phone on the LAN may use to reach this machine. */
export function collectSubjectAltNames(
  interfaces: Readonly<Partial<Record<string, readonly NetworkInterfaceInfo[]>>>,
  hostname: string,
): SubjectAltNames {
  const host = hostname.toLowerCase();
  const dns = new Set(['localhost']);
  if (host !== '' && host !== 'localhost') {
    dns.add(host);
    dns.add(host.endsWith('.local') ? host : `${host}.local`);
  }

  const ips = new Set(['127.0.0.1', '::1']);
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      const isExternalIpv4 =
        entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.');
      if (isExternalIpv4) ips.add(entry.address);
    }
  }

  return { dnsNames: [...dns], ipAddresses: [...ips].sort(compareIp) };
}

/** IPv4 before IPv6, IPv4 numerically. */
function compareIp(a: string, b: string): number {
  const aV6 = a.includes(':');
  const bV6 = b.includes(':');
  if (aV6 !== bV6) return aV6 ? 1 : -1;
  if (aV6) return a.localeCompare(b);
  const aParts = a.split('.').map(Number);
  const bParts = b.split('.').map(Number);
  for (let i = 0; i < 4; i += 1) {
    const diff = (aParts[i] ?? 0) - (bParts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function validity(now: Date, lifetimeDays: number): { notBeforeDate: Date; notAfterDate: Date } {
  const notBeforeDate = new Date(now.getTime() - BACKDATE_MS);
  return { notBeforeDate, notAfterDate: new Date(now.getTime() + lifetimeDays * DAY_MS) };
}

export async function generateCa(options: { now: Date; label: string }): Promise<PemPair> {
  const result = await generate(
    [
      { name: 'commonName', value: `Fortissimo Dev CA (${options.label})` },
      { name: 'organizationName', value: 'Fortissimo development' },
    ],
    {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      ...validity(options.now, CA_LIFETIME_DAYS),
      extensions: [
        { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
      ],
    },
  );
  return { cert: result.cert, key: result.private };
}

export async function generateLeaf(options: {
  now: Date;
  ca: PemPair;
  sans: SubjectAltNames;
}): Promise<PemPair> {
  const result = await generate([{ name: 'commonName', value: 'Fortissimo dev server' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    ...validity(options.now, LEAF_LIFETIME_DAYS),
    ca: { cert: options.ca.cert, key: options.ca.key },
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, critical: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          ...options.sans.dnsNames.map((value) => ({ type: 2 as const, value })),
          ...options.sans.ipAddresses.map((ip) => ({ type: 7 as const, ip })),
        ],
      },
    ],
  });
  return { cert: result.cert, key: result.private };
}
