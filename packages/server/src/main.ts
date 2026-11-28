import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { env, exit, stderr } from 'node:process';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { certFiles } from './paths.ts';

const config = loadConfig(env);
const files = certFiles(config.certDir);
if (!existsSync(files.cert) || !existsSync(files.key)) {
  stderr.write(`No dev certificate in ${config.certDir}. Run \`pnpm cert\` first.\n`);
  exit(1);
}

const app = await buildApp({
  logger: { level: config.logLevel },
  https: { cert: readFileSync(files.cert, 'utf8'), key: readFileSync(files.key, 'utf8') },
  webDistDir: config.webDistDir,
  trustProxy: config.trustProxy,
  tracks: { dataDir: config.dataDir, tools: config.tools, maxUploadBytes: config.maxUploadBytes },
  ...(existsSync(files.caCert) && { devCaCertPem: readFileSync(files.caCert, 'utf8') }),
});

await app.listen({
  host: config.host,
  port: config.port,
  // TLS lives in our serverFactory, so Fastify would otherwise print http:// addresses.
  listenTextResolver: (address) => `Server listening at ${address.replace(/^http:/, 'https:')}`,
});

const lanAddresses = Object.values(networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .filter((entry) => entry.family === 'IPv4' && !entry.internal)
  .map((entry) => `https://${entry.address}:${String(config.port)}`);
app.log.info(
  { urls: [`https://localhost:${String(config.port)}`, ...lanAddresses] },
  'Fortissimo server ready',
);
