import type { SyncClient } from '../net/sync-client.ts';

const fmt = (value: number | undefined, digits: number, unit: string) =>
  value === undefined || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)} ${unit}`;

/** Live sync internals for testing on real devices (BRIEF §6). */
export function DebugOverlay(props: { client: SyncClient }) {
  const { client } = props;
  const e = client.estimate;
  const welcome = client.status.phase === 'joined' ? client.status.welcome : null;
  const rows: [string, string][] = [
    ['Clock offset', fmt(e?.offsetMs, 3, 'ms')],
    ['± uncertainty (1σ)', fmt(e?.offsetUncertaintyMs, 3, 'ms')],
    ['RTT floor', fmt(e?.rttFloorMs, 2, 'ms')],
    ['Drift', e === null ? '—' : `${e.driftPpm.toFixed(1)} ppm (${e.driftSource})`],
    ['Samples used / kept', e === null ? '—' : `${String(e.usedCount)} / ${String(e.sampleCount)}`],
    ['Position error', fmt(client.playback?.positionErrorMs ?? undefined, 2, 'ms')],
    ['Presentation', client.playback?.presentSource ?? 'none'],
    ['Clock jumps', String(client.jumpResets)],
    ['Device', welcome === null ? '—' : `${welcome.deviceId} (${welcome.role})`],
    [
      'Room',
      client.room === null
        ? '—'
        : `${client.room.code} · ${String(client.room.devices.length)} devices`,
    ],
    ['Invalid frames', String(client.invalidFrames)],
  ];
  return (
    <section className="overlay" aria-label="Debug overlay" data-testid="debug-overlay">
      <dl>
        {rows.map(([label, value]) => (
          <div key={label} className="overlay__row">
            <dt>{label}</dt>
            <dd data-field={label}>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
