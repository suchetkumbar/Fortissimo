import { useMemo, useState } from 'react';
import { Link } from '../app/router.tsx';
import {
  estimateTimerResolutionMs,
  staticChecks,
  type CheckStatus,
  type OutputTimestampAssessment,
} from '../features/checks.ts';
import {
  readFeatureEnv,
  runAudioProbe,
  runMicProbe,
  runWakeLockProbe,
  type AudioProbeResult,
  type MicProbeResult,
  type WakeLockProbeResult,
} from '../features/probes.ts';

type Probe<T> =
  | { readonly phase: 'idle' }
  | { readonly phase: 'running' }
  | { readonly phase: 'done'; readonly result: T }
  | { readonly phase: 'failed'; readonly error: string };

const STATUS_TEXT: Record<CheckStatus, string> = {
  ok: 'OK',
  warn: 'Limited',
  fail: 'Missing',
  info: 'Info',
};

const formatMs = (ms: number | null, digits = 1) =>
  ms === null ? 'not reported' : `${ms.toFixed(digits)} ms`;

function Row(props: {
  id: string;
  label: string;
  status: CheckStatus;
  value?: string;
  detail?: string;
}) {
  return (
    <li className="check" data-check={props.id} data-status={props.status}>
      <div className="check__head">
        <span className="check__label">{props.label}</span>
        <span className={`badge badge--${props.status}`}>{STATUS_TEXT[props.status]}</span>
      </div>
      {props.value !== undefined && <div className="check__value">{props.value}</div>}
      {props.detail !== undefined && props.status !== 'ok' && (
        <div className="check__detail">{props.detail}</div>
      )}
    </li>
  );
}

function describeTimestamps(assessment: OutputTimestampAssessment): {
  status: CheckStatus;
  value: string;
} {
  switch (assessment.status) {
    case 'ok':
      return {
        status: 'ok',
        value: `lag ${assessment.lagMs.toFixed(1)} ms · clock ratio ${assessment.clockRatio.toFixed(5)}`,
      };
    case 'missing':
      return { status: 'warn', value: 'not available; paired clock samples will be used' };
    case 'zeros':
      return { status: 'warn', value: 'returns zeros; paired clock samples will be used' };
    case 'stalled':
      return { status: 'warn', value: 'not advancing; paired clock samples will be used' };
    case 'implausible':
      return { status: 'warn', value: `implausible (${assessment.reason}); not trusted` };
  }
}

/** A processing flag must be off for measurement; `null` means the browser didn't say. */
function processingStatus(value: boolean | string | null): { status: CheckStatus; value: string } {
  if (value === null) return { status: 'warn', value: 'not reported' };
  if (value === false) return { status: 'ok', value: 'off' };
  const mode = value === true ? 'on' : `on (${value})`;
  return { status: 'fail', value: `${mode}; the browser ignored the request` };
}

function useProbe<T>(run: () => Promise<T>) {
  const [state, setState] = useState<Probe<T>>({ phase: 'idle' });
  const start = () => {
    setState({ phase: 'running' });
    // `run` must start inside the tap handler: audio and permissions need the user gesture.
    run().then(
      (result) => {
        setState({ phase: 'done', result });
      },
      (error: unknown) => {
        setState({
          phase: 'failed',
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };
  return [state, start] as const;
}

export function FeatureCheckScreen() {
  const env = useMemo(() => readFeatureEnv(), []);
  const checks = useMemo(() => staticChecks(env), [env]);
  const [timerResolutionMs] = useState(() => estimateTimerResolutionMs(() => performance.now()));
  const [audio, startAudio] = useProbe<AudioProbeResult>(runAudioProbe);
  const [mic, startMic] = useProbe<MicProbeResult>(runMicProbe);
  const [wakeLock, startWakeLock] = useProbe<WakeLockProbeResult>(runWakeLockProbe);
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');

  const report = {
    generatedAt: new Date().toISOString(),
    env,
    timerResolutionMs,
    audio: audio.phase === 'done' ? audio.result : audio.phase,
    mic: mic.phase === 'done' ? mic.result : mic.phase,
    wakeLock: wakeLock.phase === 'done' ? wakeLock.result : wakeLock.phase,
  };
  const reportJson = JSON.stringify(report, null, 2);

  const copyReport = () => {
    navigator.clipboard.writeText(reportJson).then(
      () => {
        setCopied('copied');
      },
      () => {
        setCopied('failed');
      },
    );
  };

  return (
    <main className="screen">
      <header className="screen__header">
        <Link to="/" className="back">
          ← Back
        </Link>
        <h1>Device check</h1>
        <p className="muted">What this browser can do for Fortissimo.</p>
      </header>

      <section aria-labelledby="env-heading">
        <h2 id="env-heading">Browser</h2>
        <ul className="checks">
          {checks.map((c) => (
            <Row key={c.id} id={c.id} label={c.label} status={c.status} detail={c.detail} />
          ))}
          <Row
            id="timerResolution"
            label="Timer resolution"
            status={timerResolutionMs !== null && timerResolutionMs <= 0.1 ? 'ok' : 'warn'}
            value={
              timerResolutionMs === null ? 'clock did not move' : formatMs(timerResolutionMs, 3)
            }
            detail="Coarse timers make clock sync noisier."
          />
        </ul>
      </section>

      <section aria-labelledby="audio-heading">
        <h2 id="audio-heading">Audio output</h2>
        <p className="muted">Plays silence for about a second to measure the audio clock.</p>
        <button
          type="button"
          className="button button--primary"
          onClick={startAudio}
          disabled={audio.phase === 'running'}
        >
          {audio.phase === 'running' ? 'Measuring…' : 'Run audio checks'}
        </button>
        {audio.phase === 'failed' && <p className="error">Audio check failed: {audio.error}</p>}
        {audio.phase === 'done' && (
          <ul className="checks">
            <Row
              id="audioState"
              label="Audio running"
              status={audio.result.state === 'running' ? 'ok' : 'warn'}
              value={audio.result.state}
              detail="Audio didn't start; try tapping again."
            />
            <Row
              id="sampleRate"
              label="Sample rate"
              status="info"
              value={`${String(audio.result.sampleRateHz)} Hz`}
            />
            <Row
              id="baseLatency"
              label="Base latency"
              status={audio.result.baseLatencyMs === null ? 'warn' : 'info'}
              value={formatMs(audio.result.baseLatencyMs)}
            />
            <Row
              id="outputLatencyValue"
              label="Output latency"
              status={audio.result.outputLatencyMs === null ? 'warn' : 'info'}
              value={formatMs(audio.result.outputLatencyMs)}
              detail="Acoustic measurement will supply it."
            />
            <Row
              id="workletModule"
              label="AudioWorklet module loads"
              status={audio.result.worklet.ok ? 'ok' : 'fail'}
              value={audio.result.worklet.ok ? 'yes' : audio.result.worklet.error}
            />
            <Row
              id="outputTimestamp"
              label="Output timestamps"
              {...describeTimestamps(audio.result.outputTimestamp)}
            />
          </ul>
        )}
      </section>

      <section aria-labelledby="mic-heading">
        <h2 id="mic-heading">Microphone</h2>
        <p className="muted">
          Fortissimo listens to the room to measure when each device&apos;s sound really arrives.
          Sound is analysed on this device only and never sent anywhere. This test asks for
          permission, checks the settings, and releases the microphone straight away without
          recording.
        </p>
        <button
          type="button"
          className="button"
          onClick={startMic}
          disabled={mic.phase === 'running'}
        >
          {mic.phase === 'running' ? 'Waiting for permission…' : 'Test microphone'}
        </button>
        {mic.phase === 'failed' && <p className="error">Microphone check failed: {mic.error}</p>}
        {mic.phase === 'done' && mic.result.status !== 'granted' && (
          <ul className="checks">
            <Row
              id="micPermission"
              label="Microphone"
              status="fail"
              value={`${mic.result.status}: ${mic.result.error}`}
            />
          </ul>
        )}
        {mic.phase === 'done' && mic.result.status === 'granted' && (
          <ul className="checks">
            <Row id="micPermission" label="Microphone" status="ok" value="granted" />
            <Row
              id="echoCancellation"
              label="Echo cancellation"
              {...processingStatus(mic.result.settings.echoCancellation)}
            />
            <Row
              id="noiseSuppression"
              label="Noise suppression"
              {...processingStatus(mic.result.settings.noiseSuppression)}
            />
            <Row
              id="autoGainControl"
              label="Auto gain control"
              {...processingStatus(mic.result.settings.autoGainControl)}
            />
            <Row
              id="micSampleRate"
              label="Mic sample rate"
              status="info"
              value={
                mic.result.settings.sampleRateHz === null
                  ? 'not reported'
                  : `${String(mic.result.settings.sampleRateHz)} Hz`
              }
            />
          </ul>
        )}
      </section>

      <section aria-labelledby="wake-heading">
        <h2 id="wake-heading">Keep screen awake</h2>
        <button
          type="button"
          className="button"
          onClick={startWakeLock}
          disabled={wakeLock.phase === 'running'}
        >
          Test wake lock
        </button>
        {wakeLock.phase === 'done' && (
          <ul className="checks">
            <Row
              id="wakeLockResult"
              label="Wake lock"
              status={wakeLock.result.ok ? 'ok' : 'warn'}
              value={wakeLock.result.ok ? 'acquired and released' : wakeLock.result.error}
            />
          </ul>
        )}
      </section>

      <section aria-labelledby="report-heading">
        <h2 id="report-heading">Report</h2>
        <button type="button" className="button" onClick={copyReport}>
          {copied === 'copied' ? 'Copied' : 'Copy report'}
        </button>
        {copied === 'failed' && (
          <p className="error">Couldn&apos;t copy; select the text below instead.</p>
        )}
        <details>
          <summary>Show report</summary>
          <pre className="report" data-testid="report">
            {reportJson}
          </pre>
        </details>
      </section>
    </main>
  );
}
