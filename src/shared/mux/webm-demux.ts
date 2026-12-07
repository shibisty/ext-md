// WebM (Matroska) demuxer for captured SourceBuffer streams: finds every
// block of every cluster and where its payload lives. Clusters may be of
// unknown size and may be cut short by abort().

import { Reader, concat } from './reader';
import type { DemuxContext } from './mp4-demux';
import { MuxError, sections, tsOffsetAt, type CapturedStream, type Sample, type Track } from './types';

export const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Duration: 0x4489,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackUID: 0x73c5,
  TrackType: 0x83,
  FlagLacing: 0x9c,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  CodecDelay: 0x56aa,
  SeekPreRoll: 0x56bb,
  DefaultDuration: 0x23e383,
  ContentEncodings: 0x6d80,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  Cluster: 0x1f43b675,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  ReferenceBlock: 0xfb,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  Void: 0xec,
  CRC32: 0xbf,
} as const;

export interface ElementHeader {
  id: number;
  /** -1 = unknown size. */
  size: number;
  hdr: number;
}

/** Reads an element ID + size at u8[p]. Returns null if the bytes aren't a valid header. */
export function readHeader(u8: Uint8Array, p: number): ElementHeader | null {
  if (p >= u8.length) return null;
  const b = u8[p]!;
  if (b === 0) return null;
  const idLen = Math.clz32(b) - 23;
  if (idLen > 4 || p + idLen >= u8.length) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + u8[p + i]!;

  const s = u8[p + idLen]!;
  if (s === 0) return null;
  const sizeLen = Math.clz32(s) - 23;
  if (p + idLen + sizeLen > u8.length) return null;
  let size = s & (0xff >> sizeLen);
  let allOnes = size === 0xff >> sizeLen;
  for (let i = 1; i < sizeLen; i++) {
    const c = u8[p + idLen + i]!;
    if (c !== 0xff) allOnes = false;
    size = size * 256 + c;
  }
  return { id, size: allOnes ? -1 : size, hdr: idLen + sizeLen };
}

export interface ElementRef {
  id: number;
  start: number;
  body: number;
  end: number;
}

/** Children of a master element held fully in memory. */
export function elements(u8: Uint8Array, from: number, to: number): ElementRef[] {
  const out: ElementRef[] = [];
  let p = from;
  while (p < to) {
    const h = readHeader(u8.subarray(0, to), p);
    if (!h || h.size < 0 || p + h.hdr + h.size > to) break;
    out.push({ id: h.id, start: p, body: p + h.hdr, end: p + h.hdr + h.size });
    p += h.hdr + h.size;
  }
  return out;
}

export function readUint(u8: Uint8Array, from: number, to: number): number {
  let n = 0;
  for (let i = from; i < to; i++) n = n * 256 + u8[i]!;
  return n;
}

interface TrackState {
  track: Track;
  defaultDuration: number;
}

const NS = 1e9;
const MAX_HEADER_ELEMENT = 16 << 20;
const MAX_EXTRA = 1 << 20;

function parseTracks(
  u8: Uint8Array,
  src: number,
  ctx: DemuxContext,
): Map<number, TrackState> {
  const byNumber = new Map<number, TrackState>();
  for (const entry of elements(u8, 0, u8.length)) {
    if (entry.id !== ID.TrackEntry) continue;
    let number = 0;
    let type = 0;
    let codec = '';
    let defaultDuration = 0;
    const raw: Uint8Array[] = [];
    for (const c of elements(u8, entry.body, entry.end)) {
      if (c.id === ID.TrackNumber) number = readUint(u8, c.body, c.end);
      else if (c.id === ID.TrackUID || c.id === ID.Void || c.id === ID.CRC32) continue;
      else {
        if (c.id === ID.TrackType) type = readUint(u8, c.body, c.end);
        if (c.id === ID.CodecID) codec = String.fromCharCode(...u8.subarray(c.body, c.end)).replace(/\0+$/, '');
        if (c.id === ID.DefaultDuration) defaultDuration = readUint(u8, c.body, c.end);
        if (c.id === ID.ContentEncodings) throw new MuxError('drm-protected');
        raw.push(u8.slice(c.start, c.end));
      }
    }
    const kind = type === 1 ? 'video' : type === 2 ? 'audio' : null;
    if (!kind || !number) continue;
    const key = `${src}:${kind}`;
    let track = ctx.tracks.get(key);
    if (!track) {
      track = {
        src,
        kind,
        origin: 'webm',
        scale: NS,
        fragments: [],
        codec,
        entries: [],
        mediaTime: 0,
        entryRaw: concat(raw),
      };
      ctx.tracks.set(key, track);
    }
    byNumber.set(number, { track, defaultDuration });
  }
  return byNumber;
}

/** Walks one captured WebM stream and adds what it finds to ctx.tracks. */
export async function demuxWebm(stream: CapturedStream, src: number, ctx: DemuxContext): Promise<void> {
  const reader = new Reader(stream.blob, 4 << 20);
  let tracks = new Map<number, TrackState>();
  let scaleNs = 1e6;
  const touched = new Set<Track>();

  for (const section of sections(stream.marks, reader.size)) {
    let pos = section.start;
    let clusterTs: number | null = null;
    let pending = new Map<TrackState, Sample[]>();
    let tsOffsetNs = Math.round(tsOffsetAt(stream.marks, pos) * NS);

    const flush = () => {
      for (const [state, samples] of pending) {
        if (samples.length === 0) continue;
        for (let i = 0; i < samples.length; i++) {
          const next = samples[i + 1];
          const prev = samples[i - 1];
          const delta = next ? next.dts - samples[i]!.dts : 0;
          samples[i]!.dur = delta > 0 ? delta : state.defaultDuration || prev?.dur || 0;
        }
        const last = samples[samples.length - 1]!;
        state.track.fragments.push({
          seq: ctx.nextSeq++,
          start: samples[0]!.dts / NS,
          end: (last.dts + last.dur) / NS,
          samples,
        });
        touched.add(state.track);
      }
      pending = new Map();
    };

    const addBlock = async (body: number, size: number, simple: boolean, extra?: Uint8Array, key?: boolean) => {
      if (clusterTs === null || size < 4) return;
      const bh = await reader.bytes(body, Math.min(size, 12));
      const first = bh[0]!;
      if (first === 0) return;
      const tl = Math.clz32(first) - 23;
      if (tl + 3 > bh.length) return;
      let number = first & (0xff >> tl);
      for (let i = 1; i < tl; i++) number = number * 256 + bh[i]!;
      const state = tracks.get(number);
      if (!state) return;
      const rel = (bh[tl]! << 8) | bh[tl + 1]!;
      const flags = bh[tl + 2]!;
      const time = (clusterTs + (rel > 0x7fff ? rel - 0x10000 : rel)) * scaleNs + tsOffsetNs;
      const sample: Sample = {
        off: body + tl + 3,
        size: size - tl - 3,
        dts: time,
        pts: time,
        dur: 0,
        key: simple ? (flags & 0x80) !== 0 : key !== false,
        sdi: 0,
        flags,
      };
      if (extra?.length) sample.extra = extra;
      let list = pending.get(state);
      if (!list) pending.set(state, (list = []));
      list.push(sample);
    };

    while (pos < section.end) {
      const head = await reader.bytes(pos, Math.min(12, section.end - pos));
      const h = readHeader(head, 0);
      if (!h) break;
      const body = pos + h.hdr;

      if (h.id === ID.Segment) {
        flush();
        clusterTs = null;
        pos = body;
        continue;
      }
      if (h.id === ID.Cluster) {
        flush();
        clusterTs = null;
        tsOffsetNs = Math.round(tsOffsetAt(stream.marks, pos) * NS);
        pos = body;
        continue;
      }
      // Everything else must have a size we can step over.
      if (h.size < 0 || body + h.size > section.end) break;

      if (h.id === ID.EBML) {
        flush();
        clusterTs = null;
      } else if (h.id === ID.Info && h.size <= MAX_HEADER_ELEMENT) {
        const info = await reader.bytes(body, h.size);
        const ts = elements(info, 0, info.length).find((e) => e.id === ID.TimestampScale);
        scaleNs = ts ? readUint(info, ts.body, ts.end) || 1e6 : 1e6;
      } else if (h.id === ID.Tracks && h.size <= MAX_HEADER_ELEMENT) {
        tracks = parseTracks((await reader.bytes(body, h.size)).slice(), src, ctx);
      } else if (h.id === ID.Timestamp) {
        const t = await reader.bytes(body, h.size);
        clusterTs = readUint(t, 0, t.length);
      } else if (h.id === ID.SimpleBlock) {
        await addBlock(body, h.size, true);
      } else if (h.id === ID.BlockGroup) {
        // Walk the group's children: one Block plus small siblings we keep verbatim.
        let p = body;
        let block: { body: number; size: number } | null = null;
        let key = true;
        const extra: Uint8Array[] = [];
        while (p < body + h.size) {
          const ch = readHeader(await reader.bytes(p, Math.min(12, body + h.size - p)), 0);
          if (!ch || ch.size < 0 || p + ch.hdr + ch.size > body + h.size) break;
          if (ch.id === ID.Block) block = { body: p + ch.hdr, size: ch.size };
          else if (ch.id !== ID.Void && ch.id !== ID.CRC32 && ch.hdr + ch.size <= MAX_EXTRA) {
            if (ch.id === ID.ReferenceBlock) key = false;
            extra.push((await reader.bytes(p, ch.hdr + ch.size)).slice());
          }
          p += ch.hdr + ch.size;
        }
        if (block) await addBlock(block.body, block.size, false, concat(extra), key);
      }
      pos = body + h.size;
    }
    flush();
  }

  if (stream.sequence) {
    for (const track of touched) {
      let cursor: number | null = null;
      for (const f of [...track.fragments].sort((a, b) => a.seq - b.seq)) {
        const delta: number = cursor === null ? 0 : cursor - f.samples[0]!.dts;
        for (const s of f.samples) {
          s.dts += delta;
          s.pts += delta;
        }
        const last = f.samples[f.samples.length - 1]!;
        cursor = last.dts + last.dur;
        f.start = f.samples[0]!.dts / NS;
        f.end = cursor / NS;
      }
    }
  }
}
