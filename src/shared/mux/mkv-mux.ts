// Writes a Matroska / WebM file from demuxed tracks. Used whenever at least
// one captured track came as WebM (YouTube: VP9/AV1 video + Opus audio).
// MP4-origin tracks are carried over with their codec configuration mapped
// to the Matroska form.

import { children, type4 } from './mp4-demux';
import type { PreparedTrack } from './mp4-mux';
import { Reader, concat, view } from './reader';
import { MuxError, type Sample, type Track } from './types';
import { ID } from './webm-demux';

function idBytes(id: number): Uint8Array {
  if (id > 0xffffff) return Uint8Array.of(id >>> 24, (id >>> 16) & 0xff, (id >>> 8) & 0xff, id & 0xff);
  if (id > 0xffff) return Uint8Array.of(id >>> 16, (id >>> 8) & 0xff, id & 0xff);
  if (id > 0xff) return Uint8Array.of(id >>> 8, id & 0xff);
  return Uint8Array.of(id);
}

/** EBML size field; `width` forces a fixed length (used where the value is patched later). */
export function sizeBytes(n: number, width?: number): Uint8Array {
  let w = width ?? 1;
  if (!width) while (w < 8 && n >= 2 ** (7 * w) - 1) w++;
  const out = new Uint8Array(w);
  let rest = n;
  for (let i = w - 1; i >= 0; i--) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  out[0]! |= 0x80 >> (w - 1);
  return out;
}

function el(id: number, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  return concat([idBytes(id), sizeBytes(body.length), body]);
}
function uint(id: number, n: number, width?: number): Uint8Array {
  const bytes: number[] = [];
  let rest = Math.max(0, Math.round(n));
  do {
    bytes.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  } while (rest > 0);
  while (width && bytes.length < width) bytes.unshift(0);
  return el(id, Uint8Array.from(bytes));
}
function float64(id: number, x: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, x);
  return el(id, b);
}
function text(id: number, s: string): Uint8Array {
  return el(id, Uint8Array.from(s, (c) => c.charCodeAt(0)));
}

/** MPEG-4 descriptor walk: returns the DecoderSpecificInfo (AudioSpecificConfig) of an esds box body. */
function audioSpecificConfig(esds: Uint8Array): Uint8Array | null {
  let p = 4; // version + flags
  const readLen = (): number => {
    let len = 0;
    for (let i = 0; i < 4 && p < esds.length; i++) {
      const b = esds[p++]!;
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return len;
  };
  if (esds[p++] !== 0x03) return null;
  readLen();
  const flags = esds[p + 2]!;
  p += 3;
  if (flags & 0x80) p += 2;
  if (flags & 0x40) p += 1 + esds[p]!;
  if (flags & 0x20) p += 2;
  if (esds[p++] !== 0x04) return null;
  readLen();
  p += 13;
  if (esds[p++] !== 0x05) return null;
  const len = readLen();
  return p + len <= esds.length ? esds.slice(p, p + len) : null;
}

interface CodecMapping {
  codecId: string;
  codecPrivate?: Uint8Array;
  /** Extra TrackEntry children (CodecDelay, SeekPreRoll). */
  extra?: Uint8Array[];
}

/** Maps an MP4 sample entry to its Matroska codec description. */
function mapMp4Codec(entry: Uint8Array, kind: 'video' | 'audio'): CodecMapping {
  const type = type4(entry, 4);
  const v = view(entry);
  let from = 86;
  if (kind === 'audio') {
    const version = v.getUint16(16);
    from = version === 1 ? 52 : version === 2 ? 72 : 36;
  }
  const boxes = children(entry, from, entry.length);
  const body = (t: string): Uint8Array | undefined => {
    const b = boxes.find((x) => x.type === t);
    return b && entry.slice(b.body, b.end);
  };

  switch (type) {
    case 'avc1':
    case 'avc3': {
      const avcC = body('avcC');
      if (avcC) return { codecId: 'V_MPEG4/ISO/AVC', codecPrivate: avcC };
      break;
    }
    case 'hvc1':
    case 'hev1': {
      const hvcC = body('hvcC');
      if (hvcC) return { codecId: 'V_MPEGH/ISO/HEVC', codecPrivate: hvcC };
      break;
    }
    case 'av01': {
      const av1C = body('av1C');
      if (av1C) return { codecId: 'V_AV1', codecPrivate: av1C };
      break;
    }
    case 'vp09':
      return { codecId: 'V_VP9' };
    case 'vp08':
      return { codecId: 'V_VP8' };
    case 'mp4a': {
      const esds = body('esds');
      const asc = esds && audioSpecificConfig(esds);
      if (asc) return { codecId: 'A_AAC', codecPrivate: asc };
      break;
    }
    case 'Opus': {
      const dOps = body('dOps');
      if (dOps && dOps.length >= 11) {
        const d = view(dOps);
        const head = new Uint8Array(8 + dOps.length);
        head.set(Uint8Array.from('OpusHead', (c) => c.charCodeAt(0)));
        const h = view(head);
        head[8] = 1;
        head[9] = dOps[1]!;
        h.setUint16(10, d.getUint16(2), true);
        h.setUint32(12, d.getUint32(4), true);
        h.setInt16(16, d.getInt16(8), true);
        head.set(dOps.subarray(10), 18);
        const preSkipNs = Math.round((d.getUint16(2) / 48000) * 1e9);
        return { codecId: 'A_OPUS', codecPrivate: head, extra: [uint(ID.CodecDelay, preSkipNs), uint(ID.SeekPreRoll, 80_000_000)] };
      }
      break;
    }
  }
  throw new MuxError('unsupported', `codec ${type} in Matroska`);
}

function trackEntry(track: Track, number: number): Uint8Array {
  const head = [uint(ID.TrackNumber, number), uint(ID.TrackUID, number)];
  if (track.origin === 'webm') return el(ID.TrackEntry, ...head, track.entryRaw!);

  const entry = track.entries[0]!;
  const v = view(entry);
  const codec = mapMp4Codec(entry, track.kind);
  const parts = [
    ...head,
    uint(ID.TrackType, track.kind === 'video' ? 1 : 2),
    uint(ID.FlagLacing, 0),
    text(ID.CodecID, codec.codecId),
    ...(codec.codecPrivate ? [el(ID.CodecPrivate, codec.codecPrivate)] : []),
    ...(codec.extra ?? []),
  ];
  if (track.kind === 'video') {
    parts.push(el(ID.Video, uint(ID.PixelWidth, v.getUint16(32)), uint(ID.PixelHeight, v.getUint16(34))));
  } else {
    const rate = codec.codecId === 'A_OPUS' ? 48000 : v.getUint32(32) / 65536 || track.scale;
    parts.push(el(ID.Audio, float64(ID.SamplingFrequency, rate), uint(ID.Channels, v.getUint16(24) || 2)));
  }
  return el(ID.TrackEntry, ...parts);
}

interface Block {
  track: number;
  src: number;
  sample: Sample;
  /** Decode-order key in seconds (for interleaving). */
  order: number;
  /** Timestamp written to the file, ms from the file's start. */
  ms: number;
  video: boolean;
  fromWebm: boolean;
}

const CLUSTER_BYTES = 4 << 20;

export async function muxMkv(
  tracks: PreparedTrack[],
  blobs: Blob[],
  startSec: number,
  docType: 'webm' | 'matroska',
  mime: string,
): Promise<Blob> {
  const hasVideo = tracks.some((t) => t.track.kind === 'video');
  const readers = blobs.map((b) => new Reader(b, 4 << 20));

  // Per-track block lists (already in decode order), merged by decode time.
  // Opus from MP4: its edit list is the encoder delay, which Matroska states
  // as CodecDelay with timestamps that still include it — don't remove it twice.
  const editOf = (track: Track) => (track.origin === 'mp4' && track.codec === 'Opus' ? 0 : track.mediaTime);
  const lists: Block[][] = tracks.map(({ track, samples }, i) =>
    samples.map((sample) => ({
      track: i + 1,
      src: track.src,
      sample,
      order: (sample.dts - track.mediaTime) / track.scale - startSec,
      ms: Math.max(0, Math.round(((sample.pts - editOf(track)) / track.scale - startSec) * 1000)),
      video: track.kind === 'video',
      fromWebm: track.origin === 'webm',
    })),
  );
  let durationMs = 0;
  tracks.forEach(({ track, samples }) => {
    const last = samples[samples.length - 1]!;
    durationMs = Math.max(durationMs, ((last.pts + last.dur - track.mediaTime) / track.scale - startSec) * 1000);
  });

  const tracksEl = el(ID.Tracks, ...tracks.map((t, i) => trackEntry(t.track, i + 1)));
  const info = el(
    ID.Info,
    uint(ID.TimestampScale, 1_000_000),
    float64(ID.Duration, durationMs),
    text(ID.MuxingApp, 'Media Grabber'),
    text(ID.WritingApp, 'Media Grabber'),
  );
  const ebml = el(
    ID.EBML,
    uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8),
    text(0x4282, docType), uint(0x4287, 4), uint(0x4285, 2),
  );
  const seek = (id: number, pos: number) => el(ID.Seek, el(ID.SeekID, idBytes(id)), uint(ID.SeekPosition, pos, 8));
  const seekHead = (cuesPos: number): Uint8Array => {
    const probe = el(ID.SeekHead, seek(ID.Info, 0), seek(ID.Tracks, 0), seek(ID.Cues, 0));
    return el(ID.SeekHead, seek(ID.Info, probe.length), seek(ID.Tracks, probe.length + info.length), seek(ID.Cues, cuesPos));
  };
  /** Everything before the first cluster; `segmentSize`/`cuesPos` are only known at the end. */
  const header = (segmentSize: number, cuesPos: number): Uint8Array =>
    concat([ebml, idBytes(ID.Segment), sizeBytes(segmentSize, 8), seekHead(cuesPos), info, tracksEl]);

  const segmentStart = ebml.length + 12;
  let pos = header(0, 0).length;
  const parts: BlobPart[] = [];
  const cues: Uint8Array[] = [];

  let cluster: { ts: number; parts: Uint8Array[]; size: number; cued: boolean } | null = null;
  const flush = () => {
    if (!cluster) return;
    const ts = uint(ID.Timestamp, cluster.ts);
    const head = concat([idBytes(ID.Cluster), sizeBytes(ts.length + cluster.size, 8), ts]);
    // One Blob per cluster hands the bytes to the browser, keeping the JS heap small.
    parts.push(new Blob([head, ...cluster.parts] as BlobPart[]));
    pos += head.length + cluster.size;
    cluster = null;
  };

  const cursor = lists.map(() => 0);
  for (;;) {
    let pick = -1;
    for (let i = 0; i < lists.length; i++) {
      const b = lists[i]![cursor[i]!];
      if (b && (pick < 0 || b.order < lists[pick]![cursor[pick]!]!.order)) pick = i;
    }
    if (pick < 0) break;
    const b = lists[pick]![cursor[pick]!++]!;
    const s = b.sample;

    const span = cluster ? b.ms - cluster.ts : 0;
    if (
      !cluster ||
      span > 30_000 ||
      span < -30_000 ||
      cluster.size >= CLUSTER_BYTES ||
      (b.video && s.key && span >= 1000) ||
      (!hasVideo && span >= 5000)
    ) {
      flush();
      cluster = { ts: b.ms, parts: [], size: 0, cued: false };
    }
    if (!cluster.cued && (hasVideo ? b.video && s.key : true)) {
      cluster.cued = true;
      cues.push(
        el(ID.CuePoint, uint(ID.CueTime, b.ms), el(ID.CueTrackPositions, uint(ID.CueTrack, b.track), uint(ID.CueClusterPosition, pos - segmentStart))),
      );
    }

    const rel = b.ms - cluster.ts;
    const data = await readers[b.src]!.bytes(s.off, s.size);
    const payload = s.prefix ? concat([s.prefix, data]) : data.slice();
    let bytes: Uint8Array;
    if (s.extra) {
      const flags = (s.flags ?? 0) & 0x0e;
      const block = concat([idBytes(ID.Block), sizeBytes(4 + payload.length), Uint8Array.of(0x80 | b.track, (rel >> 8) & 0xff, rel & 0xff, flags)]);
      bytes = concat([idBytes(ID.BlockGroup), sizeBytes(block.length + payload.length + s.extra.length), block]);
      cluster.parts.push(bytes, payload, s.extra);
      cluster.size += bytes.length + payload.length + s.extra.length;
    } else {
      const flags = b.fromWebm ? (s.flags ?? 0) : s.key ? 0x80 : 0;
      bytes = concat([idBytes(ID.SimpleBlock), sizeBytes(4 + payload.length), Uint8Array.of(0x80 | b.track, (rel >> 8) & 0xff, rel & 0xff, flags)]);
      cluster.parts.push(bytes, payload);
      cluster.size += bytes.length + payload.length;
    }
  }
  flush();

  const cuesPos = pos - segmentStart;
  const cuesEl = el(ID.Cues, ...cues);
  const total = pos + cuesEl.length;
  return new Blob([header(total - segmentStart, cuesPos) as BlobPart, ...parts, cuesEl as BlobPart], { type: mime });
}
