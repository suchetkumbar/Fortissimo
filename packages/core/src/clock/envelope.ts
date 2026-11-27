export interface EnvelopePoint {
  readonly t: number;
  readonly y: number;
}

/**
 * Slope of the lower envelope of (t, y), as in Moon, Skelly & Towsley (1999), "Estimation and
 * removal of clock skew from network delay measurements": the line that stays below every point
 * and maximizes the sum of its values. That optimum is the lower-convex-hull edge under the mean
 * time.
 *
 * For one-way delays (forward t2 − t1 or reverse t4 − t3), the lower edge is the path's base delay
 * plus the clock offset, so its slope is the drift. Queueing and spikes only add delay, so they sit
 * above the edge and don't disturb it; the error shrinks like 1/N rather than 1/√N.
 */
export function lowerEnvelopeSlope(points: readonly EnvelopePoint[]): number | null {
  if (points.length < 2) return null;
  const sorted = [...points].sort((p, q) => p.t - q.t || p.y - q.y);
  const spanT = (sorted[sorted.length - 1]?.t ?? 0) - (sorted[0]?.t ?? 0);
  if (spanT === 0) return null;

  // Andrew's monotone chain, lower hull only. For equal t keep the lowest y (sorted first).
  const hull: EnvelopePoint[] = [];
  for (const p of sorted) {
    if (hull[hull.length - 1]?.t === p.t) continue;
    while (hull.length >= 2) {
      const a = hull[hull.length - 2];
      const b = hull[hull.length - 1];
      if (a === undefined || b === undefined) break;
      const cross = (b.t - a.t) * (p.y - a.y) - (b.y - a.y) * (p.t - a.t);
      if (cross > 0) break; // left turn: b stays on the lower hull
      hull.pop();
    }
    hull.push(p);
  }

  const tMean = points.reduce((sum, p) => sum + p.t, 0) / points.length;
  for (let i = 0; i + 1 < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[i + 1];
    if (a !== undefined && b !== undefined && tMean >= a.t && tMean <= b.t) {
      return (b.y - a.y) / (b.t - a.t);
    }
  }
  return null;
}
