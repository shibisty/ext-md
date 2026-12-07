// Puts a track's captured segments into playback order. The player may have
// appended them out of order (seeking), twice (re-buffering after eviction)
// or in several qualities (adaptive switching) — the output is one
// non-overlapping sequence.

import type { Fragment, Sample, Track } from './types';

const EPS = 0.001;

/**
 * Orders fragments by time and resolves overlaps:
 *  - same start: the longer one wins, then the later-appended one;
 *  - a fragment fully covered by the previous one is dropped;
 *  - a partial overlap cuts the tail of the earlier fragment (dropping the
 *    end of a GOP in decode order never breaks the frames kept), provided
 *    the later one starts on a keyframe.
 */
export function arrange(fragments: Fragment[], scale: number): Fragment[] {
  const sorted = fragments
    .filter((f) => f.samples.length > 0)
    .sort((a, b) => a.start - b.start || a.seq - b.seq);
  const out: Fragment[] = [];
  for (const f of sorted) {
    const k = out[out.length - 1];
    if (!k || f.start >= k.end - EPS) {
      out.push(f);
      continue;
    }
    const fKey = f.samples[0]!.key;
    if (Math.abs(f.start - k.start) < EPS) {
      const better = f.end > k.end + EPS || (Math.abs(f.end - k.end) <= EPS && f.seq > k.seq);
      if (better && (fKey || !k.samples[0]!.key)) out[out.length - 1] = f;
      continue;
    }
    if (f.end <= k.end + EPS || !fKey) continue;
    const kept = k.samples.filter((s) => s.dts / scale < f.start - EPS / 10);
    if (kept.length === 0) out.pop();
    else out[out.length - 1] = { ...k, samples: kept, end: f.start };
    out.push(f);
  }
  return out;
}

/** All samples of the arranged fragments, in decode order. */
export function flatten(fragments: Fragment[]): Sample[] {
  const out: Sample[] = [];
  for (const f of fragments) for (const s of f.samples) out.push(s);
  return out;
}

/** Earliest presentation time of a track in seconds (edit list applied). */
export function trackStart(track: Track, fragments: Fragment[]): number {
  const first = fragments[0];
  if (!first) return Infinity;
  let min = Infinity;
  for (const s of first.samples) min = Math.min(min, s.pts);
  return (min - track.mediaTime) / track.scale;
}

/** Seconds actually covered by the arranged fragments (gaps excluded). */
export function coveredSeconds(fragments: Fragment[]): number {
  let total = 0;
  for (const f of fragments) total += Math.max(0, f.end - f.start);
  return total;
}

type Range = [number, number];

function merge(ranges: Range[], tolerance: number): Range[] {
  const out: Range[] = [];
  for (const r of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + tolerance) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

function intersect(a: Range[], b: Range[]): Range[] {
  const out: Range[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (hi > lo) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++;
    else j++;
  }
  return out;
}

const JOIN_TOLERANCE = 0.1;
const MIN_PIECE = 0.2;
const AUDIO_PAD = 0.15;

/**
 * Cuts out the parts of the video that were never recorded (skipped by
 * seeking) so the file plays straight through: keeps only the stretches
 * where every track has data, starts each stretch on a video keyframe, and
 * closes the holes by shifting what follows. All tracks are cut at the same
 * places, so picture and sound stay in sync. Returns each track's samples,
 * re-timed (the Sample objects are modified in place).
 *
 * A hole left in place would be a single very long sample, and players
 * disagree on what to do with one in an audio track.
 */
export function collapse(tracks: { track: Track; fragments: Fragment[] }[]): Sample[][] {
  const time = (t: Track, s: Sample) => (s.dts - t.mediaTime) / t.scale;
  const lists = tracks.map((t) => flatten(t.fragments));
  // Audio and video segments never begin at exactly the same instant. Audio
  // ranges are widened a little so a stretch can start on the video keyframe
  // even if the audio joins a few milliseconds later.
  const hasVideo = tracks.some((t) => t.track.kind === 'video');
  const coverage = tracks.map((t) => {
    const pad = hasVideo && t.track.kind === 'audio' ? AUDIO_PAD : 0;
    const shift = t.track.mediaTime / t.track.scale;
    return merge(
      t.fragments.map((f): Range => [f.start - shift - pad, f.end - shift + pad]),
      JOIN_TOLERANCE,
    );
  });
  let common = coverage[0] ?? [];
  for (const c of coverage.slice(1)) common = intersect(common, c);
  common = common.filter((r) => r[1] - r[0] >= MIN_PIECE);
  // The tracks never overlap: cutting would leave nothing, keep them as they are.
  if (common.length === 0) return lists;

  const out: Sample[][] = tracks.map(() => []);
  const shifts: [Sample, number][] = [];
  let cursor = common[0]![0]; // where the next stretch lands on the output timeline
  for (const [a, b] of common) {
    // Every video track must start the stretch on a keyframe.
    let from = a;
    let ok = true;
    tracks.forEach((t, i) => {
      if (t.track.kind !== 'video') return;
      const key = lists[i]!.find((s) => s.key && time(t.track, s) >= a - 0.001 && time(t.track, s) < b);
      if (!key) ok = false;
      else from = Math.max(from, time(t.track, key));
    });
    if (!ok || b - from < MIN_PIECE) continue;

    const shift = from - cursor;
    tracks.forEach((t, i) => {
      const ticks = Math.round(shift * t.track.scale);
      for (const s of lists[i]!) {
        const at = time(t.track, s);
        if (at < from - 0.001 || at >= b - 0.0005) continue;
        shifts.push([s, ticks]);
        out[i]!.push(s);
      }
    });
    cursor += b - from;
  }
  if (out.some((l) => l.length === 0)) return lists;
  for (const [s, ticks] of shifts) {
    s.dts -= ticks;
    s.pts -= ticks;
  }
  return out;
}
