import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { argv, env, exit, stdout } from 'node:process';
import { certFiles, DEFAULT_CERT_DIR } from '../paths.ts';
import { collectSubjectAltNames, generateCa, generateLeaf, type PemPair } from './cert.ts';

/**
 * `pnpm cert [--if-missing] [--new-ca]`
 * Issues a dev TLS certificate for this machine's current names and LAN addresses, signed by a local CA
 * that is reused across runs (so a phone that trusts the CA keeps trusting new leaf certificates).
 */
async function main(args: readonly string[]): Promise<number> {
  const certDir = env['FORTISSIMO_CERT_DIR'] ?? DEFAULT_CERT_DIR;
  const files = certFiles(certDir);

  if (args.includes('--if-missing') && existsSync(files.cert) && existsSync(files.key)) {
    stdout.write(`cert: using existing ${files.cert}\n`);
    return 0;
  }

  mkdirSync(certDir, { recursive: true });
  const now = new Date();
  const host = hostname();

  let ca: PemPair;
  const reuseCa = !args.includes('--new-ca') && existsSync(files.caCert) && existsSync(files.caKey);
  if (reuseCa) {
    ca = { cert: readFileSync(files.caCert, 'utf8'), key: readFileSync(files.caKey, 'utf8') };
  } else {
    ca = await generateCa({ now, label: host });
    writeFileSync(files.caCert, ca.cert);
    writeFileSync(files.caKey, ca.key, { mode: 0o600 });
  }

  const sans = collectSubjectAltNames(networkInterfaces(), host);
  const leaf = await generateLeaf({ now, ca, sans });
  writeFileSync(files.cert, leaf.cert);
  writeFileSync(files.key, leaf.key, { mode: 0o600 });

  const caFingerprint = new X509Certificate(ca.cert).fingerprint256;
  stdout.write(
    [
      `cert: ${reuseCa ? 'reused' : 'created'} CA   ${files.caCert}`,
      `      CA SHA-256 fingerprint ${caFingerprint}`,
      `cert: issued leaf ${files.cert}`,
      `      DNS: ${sans.dnsNames.join(', ')}`,
      `      IP:  ${sans.ipAddresses.join(', ')}`,
      'Phones: open the https://<LAN IP> URL and accept the warning, or install ca.crt once',
      'to trust every future dev certificate (see README, "Testing on phones").',
      '',
    ].join('\n'),
  );
  return 0;
}

exit(await main(argv.slice(2)));
