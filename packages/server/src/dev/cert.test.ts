import type { NetworkInterfaceInfo } from 'node:os';
import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { collectSubjectAltNames, generateCa, generateLeaf } from './cert.ts';

const iface = (address: string, internal = false): NetworkInterfaceInfo =>
  address.includes(':')
    ? {
        address,
        netmask: 'ffff:ffff:ffff:ffff::',
        family: 'IPv6',
        mac: '00:00:00:00:00:00',
        internal,
        cidr: null,
        scopeid: 0,
      }
    : {
        address,
        netmask: '255.255.255.0',
        family: 'IPv4',
        mac: '00:00:00:00:00:00',
        internal,
        cidr: null,
      };

describe('collectSubjectAltNames', () => {
  it('always covers localhost and loopback, plus every external IPv4', () => {
    const sans = collectSubjectAltNames(
      {
        lo: [iface('127.0.0.1', true), iface('::1', true)],
        wifi: [iface('192.168.1.23'), iface('fe80::1')],
        eth: [iface('10.0.0.5')],
      },
      'party-laptop',
    );
    expect(sans.dnsNames).toEqual(['localhost', 'party-laptop', 'party-laptop.local']);
    expect(sans.ipAddresses).toEqual(['10.0.0.5', '127.0.0.1', '192.168.1.23', '::1']);
  });

  it('skips link-local IPv4 and duplicates, and lowercases the hostname', () => {
    const sans = collectSubjectAltNames(
      { a: [iface('169.254.10.1'), iface('192.168.1.23')], b: [iface('192.168.1.23')] },
      'Party-Laptop',
    );
    expect(sans.ipAddresses).toEqual(['127.0.0.1', '192.168.1.23', '::1']);
    expect(sans.dnsNames).toContain('party-laptop.local');
  });

  it('does not duplicate localhost when the hostname is localhost', () => {
    const sans = collectSubjectAltNames({}, 'localhost');
    expect(sans.dnsNames).toEqual(['localhost']);
  });
});

describe('generateCa / generateLeaf', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const sans = { dnsNames: ['localhost', 'box.local'], ipAddresses: ['127.0.0.1', '192.168.1.23'] };

  it('issues a CA and a leaf that chains to it with the requested SANs', async () => {
    const ca = await generateCa({ now, label: 'box' });
    const leaf = await generateLeaf({ now, ca, sans });

    const caCert = new X509Certificate(ca.cert);
    const leafCert = new X509Certificate(leaf.cert);

    expect(caCert.ca).toBe(true);
    expect(leafCert.ca).toBe(false);
    expect(leafCert.checkIssued(caCert)).toBe(true);
    expect(leafCert.verify(caCert.publicKey)).toBe(true);

    const altNames = leafCert.subjectAltName ?? '';
    for (const dns of sans.dnsNames) expect(altNames).toContain(`DNS:${dns}`);
    for (const ip of sans.ipAddresses) expect(altNames).toContain(`IP Address:${ip}`);
    expect(leafCert.keyUsage).toContain('1.3.6.1.5.5.7.3.1'); // serverAuth
  });

  it('keeps the leaf valid for at most 397 days (Apple limit is 398)', async () => {
    const ca = await generateCa({ now, label: 'box' });
    const leaf = await generateLeaf({ now, ca, sans });
    const leafCert = new X509Certificate(leaf.cert);
    const lifetimeDays =
      (Date.parse(leafCert.validTo) - Date.parse(leafCert.validFrom)) / 86_400_000;
    expect(lifetimeDays).toBeLessThanOrEqual(398);
    expect(Date.parse(leafCert.validFrom)).toBeLessThan(now.getTime());
  });
});
