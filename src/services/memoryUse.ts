/** [Unix ms, bytes] */
export type Sample = [number, number];

// More than the graph is wide in dots would only make the line hairy.
const POINTS = 120;
const SAMPLE_EVERY_MS = 30_000;
const STEPS_MB = [10, 25, 50, 100, 250, 500, 1000];
const MAX_LINES = 4;

/** The samples to draw, in stretches: a PC that slept left a hole, not a line.
 *  Where several share a dot, the highest counts, so no peak goes missing. */
export function stretches(samples: Sample[], from: number, to: number): Sample[][] {
  const step = Math.max(1, (to - from) / POINTS);
  const out: Sample[][] = [];
  let last = { slot: -1, at: -Infinity };
  for (const sample of samples) {
    if (sample[0] < from) continue;
    const slot = Math.floor((sample[0] - from) / step);
    const line = out[out.length - 1];
    if (slot === last.slot) {
      if (sample[1] > line[line.length - 1][1]) line[line.length - 1] = sample;
    } else if (sample[0] - last.at > 3 * SAMPLE_EVERY_MS) {
      out.push([sample]);
    } else {
      line.push(sample);
    }
    last = { slot, at: sample[0] };
  }
  return out;
}

/** Round grid lines from 0 to just above `mb`. */
export function gridLines(mb: number): number[] {
  const step = STEPS_MB.find((s) => mb <= s * MAX_LINES) ?? Math.ceil(mb / MAX_LINES / 1000) * 1000;
  return Array.from({ length: Math.max(1, Math.ceil(mb / step)) + 1 }, (_, i) => i * step);
}

export const toMb = (bytes: number) => bytes / 1024 / 1024;
