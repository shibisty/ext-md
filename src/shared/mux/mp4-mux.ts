// Writes an ordinary (non-fragmented, "faststart") MP4 from demuxed fMP4
// tracks. Sample data is never copied through JS: the mdat is assembled from
// Blob slices of the captured streams.

import { concat } from './reader';
import type { Sample, Track } from './types';

export interface PreparedTrack {
  track: Track;
  samples: Sample[];
}

const MOVIE_SCALE = 1000;

function u16(n: number): Uint8Array {
  return Uint8Array.of((n >>> 8) & 0xff, n & 0xff);
}
function u32(n: number): Uint8Array {
  return Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}
function u64(n: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(Math.max(0, Math.round(n))));
  return out;
}
function i64(n: number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, BigInt(Math.round(n)));
  return out;
}
function ascii(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = concat(parts);
  return concat([u32(body.length + 8), ascii(type), body]);
}
function full(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(type, Uint8Array.of(version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff), ...parts);
}
/** A table of 32-bit big-endian integers. */
function table(values: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const v = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) v.setUint32(i * 4, values[i]! >>> 0);
  return out;
}

const MATRIX = table([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]);

interface Chunk {
  src: number;
  off: number;
  size: number;
  first: number;
  count: number;
  sdi: number;
  /** Seconds, for interleaving tracks in the mdat. */
  time: number;
  track: number;
}

interface TrackPlan {
  id: number;
  chunks: Chunk[];
  /** Presentation duration in movie timescale units. */
  duration: number;
  /** Builds the trak box given the absolute file offset of each chunk. */
  build(offsets: number[], co64: boolean): Uint8Array;
}

function planTrack({ track, samples }: PreparedTrack, index: number, startSec: number): TrackPlan {
  const id = index + 1;
  const n = samples.length;
  const scale = track.scale;

  // Durations come from the gaps between decode times, so a part of the
  // video that was never recorded becomes one long sample instead of
  // shifting everything after it (which would break audio/video sync).
  const durations = new Array<number>(n);
  let mediaDuration = 0;
  for (let i = 0; i < n; i++) {
    const next = samples[i + 1];
    const d = next ? Math.max(0, next.dts - samples[i]!.dts) : samples[i]!.dur || durations[i - 1] || 1;
    durations[i] = d;
    mediaDuration += d;
  }

  // Edit list: maps the track's own clock onto a file that starts at 0.
  // Written explicitly as "wait `lead`, then play from the first presented
  // frame": players (ffmpeg-based ones included) snap an edit that begins
  // between two frames, which would shift the track by a frame or two.
  let minPts = Infinity;
  let maxEnd = -Infinity;
  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    minPts = Math.min(minPts, s.pts);
    maxEnd = Math.max(maxEnd, s.pts + (s.dur || durations[i]!));
  }
  const startsAt = (minPts - track.mediaTime) / scale - startSec; // seconds into the file
  const lead = startsAt > 0.0005 ? Math.round(startsAt * MOVIE_SCALE) : 0;
  const trim = startsAt < 0 ? Math.round(-startsAt * scale) : 0; // source edit cut into the first frames
  const mediaTime = Math.max(0, minPts - samples[0]!.dts) + trim;
  const shown = Math.round((Math.max(0, maxEnd - minPts - trim) / scale) * MOVIE_SCALE);
  const duration = lead + shown;

  const chunks: Chunk[] = [];
  let cur: Chunk | null = null;
  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    const joins =
      cur !== null &&
      s.off === cur.off + cur.size &&
      s.sdi === cur.sdi &&
      s.dts - samples[cur.first]!.dts < scale; // at most ~1 s per chunk
    if (cur && joins) {
      cur.size += s.size;
      cur.count++;
    } else {
      cur = { src: track.src, off: s.off, size: s.size, first: i, count: 1, sdi: s.sdi, time: (s.dts - track.mediaTime) / scale, track: index };
      chunks.push(cur);
    }
  }

  const rle = (values: number[]): number[] => {
    const out: number[] = [];
    for (let i = 0; i < values.length; ) {
      let j = i;
      while (j < values.length && values[j] === values[i]) j++;
      out.push(j - i, values[i]!);
      i = j;
    }
    return out;
  };

  const stts = rle(durations);
  const offsets = samples.map((s) => s.pts - s.dts);
  const hasCtts = offsets.some((o) => o !== 0);
  const cttsVersion = offsets.some((o) => o < 0) ? 1 : 0;
  const keys: number[] = [];
  for (let i = 0; i < n; i++) if (samples[i]!.key) keys.push(i + 1);

  const stsc: number[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    const p = chunks[i - 1];
    if (!p || p.count !== c.count || p.sdi !== c.sdi) stsc.push(i + 1, c.count, c.sdi + 1);
  }

  const edit = (length: number, time: number) => [u64(length), i64(time), u16(1), u16(0)];
  const edts =
    lead === 0 && mediaTime === 0
      ? []
      : [box('edts', full('elst', 1, 0, u32(lead ? 2 : 1), ...(lead ? edit(lead, -1) : []), ...edit(shown, mediaTime)))];

  const isVideo = track.kind === 'video';
  const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(duration), new Uint8Array(8), track.tkhdTail!);
  const mdhd =
    mediaDuration > 0xffffffff
      ? full('mdhd', 1, 0, u64(0), u64(0), u32(scale), u64(mediaDuration), track.mdhdLang!)
      : full('mdhd', 0, 0, u32(0), u32(0), u32(scale), u32(mediaDuration), track.mdhdLang!);
  const header = isVideo ? full('vmhd', 0, 1, new Uint8Array(8)) : full('smhd', 0, 0, new Uint8Array(4));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));

  const fixed = [
    full('stsd', 0, 0, u32(track.entries.length), ...track.entries),
    full('stts', 0, 0, u32(stts.length / 2), table(stts)),
    ...(hasCtts ? [full('ctts', cttsVersion, 0, u32(rle(offsets).length / 2), table(rle(offsets)))] : []),
    ...(isVideo && keys.length < n ? [full('stss', 0, 0, u32(keys.length), table(keys))] : []),
    full('stsc', 0, 0, u32(stsc.length / 3), table(stsc)),
    full('stsz', 0, 0, u32(0), u32(n), table(samples.map((s) => s.size))),
  ];

  return {
    id,
    chunks,
    duration,
    build(chunkOffsets, co64) {
      const stco = co64
        ? full('co64', 0, 0, u32(chunkOffsets.length), concat(chunkOffsets.map(u64)))
        : full('stco', 0, 0, u32(chunkOffsets.length), table(chunkOffsets));
      const stbl = box('stbl', ...fixed, stco);
      return box('trak', tkhd, ...edts, box('mdia', mdhd, track.hdlr!, box('minf', header, dinf, stbl)));
    },
  };
}

/**
 * Builds the MP4. `startSec` is the earliest presentation time across the
 * tracks — the file's time 0.
 */
export function muxMp4(tracks: PreparedTrack[], blobs: Blob[], startSec: number, mime: string): Blob {
  const plans = tracks.map((t, i) => planTrack(t, i, startSec));
  const order = plans.flatMap((p) => p.chunks).sort((a, b) => a.time - b.time || a.track - b.track);

  let dataSize = 0;
  for (const c of order) dataSize += c.size;
  const co64 = dataSize > 0xfff00000;
  const mdatHeader = dataSize + 8 > 0xffffffff ? concat([u32(1), ascii('mdat'), u64(dataSize + 16)]) : concat([u32(dataSize + 8), ascii('mdat')]);

  const ftyp = box('ftyp', ascii('isom'), u32(0x200), ascii('isomiso2mp41'));
  const duration = Math.max(...plans.map((p) => p.duration));
  const mvhd = full(
    'mvhd', 0, 0,
    u32(0), u32(0), u32(MOVIE_SCALE), u32(duration),
    u32(0x10000), u16(0x100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(plans.length + 1),
  );

  const moovAt = (base: number): Uint8Array => {
    const perTrack: number[][] = plans.map(() => []);
    let pos = base;
    for (const c of order) {
      perTrack[c.track]!.push(pos);
      pos += c.size;
    }
    return box('moov', mvhd, ...plans.map((p, i) => p.build(perTrack[i]!, co64)));
  };
  // The moov's size doesn't depend on the offsets, so measure it once.
  const base = ftyp.length + moovAt(0).length + mdatHeader.length;
  const moov = moovAt(base);

  const parts: BlobPart[] = [ftyp as BlobPart, moov as BlobPart, mdatHeader as BlobPart];
  for (const c of order) parts.push(blobs[c.src]!.slice(c.off, c.off + c.size));
  return new Blob(parts, { type: mime });
}
