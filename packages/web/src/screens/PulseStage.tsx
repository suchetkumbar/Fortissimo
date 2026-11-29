import { useEffect, useRef } from 'react';

/** One dot on the stage's outer ring (the same picture as the Android app's). */
export interface StageSpeaker {
  readonly self: boolean;
  /** ok: playing in step; known: in the room (guests don't see others' health); away; pending. */
  readonly state: 'ok' | 'known' | 'away' | 'pending' | 'trouble';
}

/** One pulse per period of the shared clock, so every device in the room pulses at the same instant. */
const PULSE_PERIOD_MS = 1000;

/** e.g. "3 speakers"; for screen readers, in place of the picture. */
export function stageLabel(speakers: readonly StageSpeaker[]): string {
  const n = speakers.length;
  return `${String(n)} ${n === 1 ? 'speaker' : 'speakers'} in the room`;
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * The room as a speaker cone: each speaker is a dot on the outer ring and, while music plays, the
 * cone kicks and a ring of sound leaves it once a second on the server's clock.
 */
export function PulseStage(props: {
  speakers: readonly StageSpeaker[];
  playing: boolean;
  /** Server time now, or null before the clock is synced. */
  serverNowMs: () => number | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext('2d');
    if (el === null || g === null || g === undefined) return undefined;
    const colors = {
      bg: cssVar('--bg'),
      high: cssVar('--surface-high'),
      border: cssVar('--border'),
      fg: cssVar('--fg'),
      muted: cssVar('--muted'),
      accent: cssVar('--accent'),
      accentDim: cssVar('--accent-dim'),
      ok: cssVar('--ok'),
      fail: cssVar('--fail'),
    };
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;

    const draw = () => {
      const { speakers, playing, serverNowMs } = latest.current;
      const dpr = window.devicePixelRatio || 1;
      const size = el.clientWidth * dpr;
      if (el.width !== size) {
        el.width = size;
        el.height = size;
      }
      const now = playing && !reduce ? serverNowMs() : null;
      const p = now === null ? -1 : (now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS;
      const beat = p >= 0 ? (1 - p) ** 6 : 0;
      const c = size / 2;
      const r = size / 2;
      const ring = (radius: number, color: string, width: number) => {
        g.beginPath();
        g.arc(c, c, radius, 0, Math.PI * 2);
        g.strokeStyle = color;
        g.lineWidth = width;
        g.stroke();
      };
      const disc = (x: number, y: number, radius: number, fill: string | CanvasGradient) => {
        g.beginPath();
        g.arc(x, y, radius, 0, Math.PI * 2);
        g.fillStyle = fill;
        g.fill();
      };

      g.clearRect(0, 0, size, size);
      for (const f of [0.84, 0.66, 0.5]) ring(r * f, colors.border, dpr);
      if (p >= 0) {
        g.globalAlpha = 0.55 * (1 - p);
        ring(r * (0.34 + 0.5 * p), colors.accent, dpr + 5 * dpr * (1 - p));
        g.globalAlpha = 1;
      }
      const cone = r * 0.34;
      const coneFill = g.createRadialGradient(c, c, 0, c, c, cone);
      coneFill.addColorStop(0, colors.high);
      coneFill.addColorStop(1, colors.bg);
      disc(c, c, cone, coneFill);
      g.globalAlpha = 0.18 + 0.5 * beat;
      ring(cone * 0.93, colors.accent, 3 * dpr);
      g.globalAlpha = 1;
      ring(cone * 0.7, colors.border, dpr);
      const cap = cone * (0.36 + 0.05 * beat);
      const capFill = g.createRadialGradient(c - cap * 0.35, c - cap * 0.35, 0, c, c, cap * 1.7);
      capFill.addColorStop(0, colors.accent);
      capFill.addColorStop(1, colors.accentDim);
      disc(c, c, cap, capFill);

      speakers.forEach((s, i) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * i) / speakers.length;
        const x = c + Math.cos(angle) * r * 0.84;
        const y = c + Math.sin(angle) * r * 0.84;
        const color = {
          ok: colors.ok,
          known: colors.fg,
          away: colors.border,
          pending: colors.muted,
          trouble: colors.fail,
        }[s.state];
        const dot = (s.self ? 9 : 7) * dpr;
        if ((s.state === 'ok' || s.state === 'known') && beat > 0) {
          g.globalAlpha = 0.4 * beat;
          disc(x, y, dot * 2, color);
          g.globalAlpha = 1;
        }
        disc(x, y, dot + 4 * dpr, colors.bg);
        disc(x, y, dot, color);
        if (s.self) {
          g.beginPath();
          g.arc(x, y, dot + 2 * dpr, 0, Math.PI * 2);
          g.strokeStyle = colors.fg;
          g.lineWidth = 1.5 * dpr;
          g.stroke();
        }
      });
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <canvas
      ref={canvas}
      className="stage"
      role="img"
      aria-label={stageLabel(props.speakers)}
      data-testid="stage"
    />
  );
}
