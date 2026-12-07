// Fragmented-MP4 demuxer: turns the bytes one SourceBuffer was fed (init
// segments + moof/mdat media segments, in any order, possibly cut short by
// abort()) into per-track sample lists. Only moov/moof boxes are read; sample
// data stays in the Blob.

import { Reader, bytesEqual, view } from './reader';
import { MuxError, sections, tsOffsetAt, type CapturedStream, type Fragment, type Sample, type Track } from './types';

export interface BoxRef {
  type: string;
  start: number;
  body: number;
  end: number;
}

export function type4(u8: Uint8Array, p: number): string {
  return String.fromCharCode(u8[p]!, u8[p + 1]!, u8[p + 2]!, u8[p + 3]!);
}

/** Child boxes laid out in u8[from, to). Stops quietly at the first malformed box. */
export function children(u8: Uint8Array, from: number, to: number): BoxRef[] {
  const out: BoxRef[] = [];
  const v = view(u8);
  let p = from;
  while (p + 8 <= to) {
    let size = v.getUint32(p);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > to) break;
      size = Number(v.getBigUint64(p + 8));
      hdr = 16;
    } else if (size === 0) {
      size = to - p;
    }
    if (size < hdr || p + size > to) break;
    out.push({ type: type4(u8, p + 4), start: p, body: p + hdr, end: p + size });
    p += size;
  }
  return out;
}

const child = (u8: Uint8Array, parent: BoxRef, type: string): BoxRef | undefined =>
  children(u8, parent.body, parent.end).find((b) => b.type === type);

interface InitTrack {
  id: number;
  kind: 'video' | 'audio';
  scale: number;
  entries: Uint8Array[];
  tkhdTail: Uint8Array;
  mdhdLang: Uint8Array;
  hdlr: Uint8Array;
  mediaTime: number;
  trex: { sdi: number; dur: number; size: number; flags: number };
}

/** Parses a moov box (header included) into its audio/video tracks. */
export function parseInit(moov: Uint8Array): InitTrack[] {
  const v = view(moov);
  const top = children(moov, 8, moov.length);
  const trex = new Map<number, InitTrack['trex']>();
  const mvex = top.find((b) => b.type === 'mvex');
  if (mvex) {
    for (const b of children(moov, mvex.body, mvex.end)) {
      if (b.type !== 'trex' || b.end - b.body < 24) continue;
      trex.set(v.getUint32(b.body + 4), {
        sdi: v.getUint32(b.body + 8),
        dur: v.getUint32(b.body + 12),
        size: v.getUint32(b.body + 16),
        flags: v.getUint32(b.body + 20),
      });
    }
  }

  const tracks: InitTrack[] = [];
  for (const trak of top.filter((b) => b.type === 'trak')) {
    const tkhd = child(moov, trak, 'tkhd');
    const mdia = child(moov, trak, 'mdia');
    if (!tkhd || !mdia) continue;
    const mdhd = child(moov, mdia, 'mdhd');
    const hdlr = child(moov, mdia, 'hdlr');
    const minf = child(moov, mdia, 'minf');
    const stbl = minf && child(moov, minf, 'stbl');
    const stsd = stbl && child(moov, stbl, 'stsd');
    if (!mdhd || !hdlr || !stsd) continue;

    const handler = type4(moov, hdlr.body + 8);
    const kind = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : null;
    if (!kind) continue;

    const id = v.getUint32(tkhd.body + 4 + (moov[tkhd.body] === 1 ? 16 : 8));
    const scale = v.getUint32(mdhd.body + 4 + (moov[mdhd.body] === 1 ? 16 : 8));
    if (!scale) continue;

    const entries = children(moov, stsd.body + 8, stsd.end).map((b) => moov.slice(b.start, b.end));
    if (entries.length === 0) continue;
    for (const e of entries) {
      const t = type4(e, 4);
      if (t === 'encv' || t === 'enca' || t === 'encs') throw new MuxError('drm-protected');
    }

    let mediaTime = 0;
    const edts = child(moov, trak, 'edts');
    const elst = edts && child(moov, edts, 'elst');
    if (elst) {
      const v1 = moov[elst.body] === 1;
      const count = v.getUint32(elst.body + 4);
      let p = elst.body + 8;
      for (let i = 0; i < count && p + (v1 ? 20 : 12) <= elst.end; i++, p += v1 ? 20 : 12) {
        const time = v1 ? Number(v.getBigInt64(p + 8)) : v.getInt32(p + 4);
        if (time >= 0) {
          mediaTime = time;
          break;
        }
      }
    }

    tracks.push({
      id,
      kind,
      scale,
      entries,
      tkhdTail: moov.slice(tkhd.end - 52, tkhd.end),
      mdhdLang: moov.slice(mdhd.end - 4, mdhd.end),
      hdlr: moov.slice(hdlr.start, hdlr.end),
      mediaTime,
      trex: trex.get(id) ?? { sdi: 1, dur: 0, size: 0, flags: 0 },
    });
  }
  return tracks;
}

interface StreamState {
  init: InitTrack[];
  /** For each init track: local sample-description index → index in Track.entries. */
  entryMap: Map<InitTrack, number[]>;
  target: Map<InitTrack, Track>;
}

export interface DemuxContext {
  tracks: Map<string, Track>;
  nextSeq: number;
}

function adoptInit(state: StreamState, init: InitTrack[], src: number, ctx: DemuxContext): void {
  state.init = init;
  for (const it of init) {
    const key = `${src}:${it.kind}`;
    let track = ctx.tracks.get(key);
    if (!track) {
      track = {
        src,
        kind: it.kind,
        origin: 'mp4',
        scale: it.scale,
        fragments: [],
        codec: type4(it.entries[0]!, 4),
        entries: [],
        tkhdTail: it.tkhdTail,
        mdhdLang: it.mdhdLang,
        hdlr: it.hdlr,
        mediaTime: it.mediaTime,
      };
      ctx.tracks.set(key, track);
    }
    const map = it.entries.map((e) => {
      const found = track.entries.findIndex((x) => bytesEqual(x, e));
      if (found >= 0) return found;
      track.entries.push(e);
      return track.entries.length - 1;
    });
    state.entryMap.set(it, map);
    state.target.set(it, track);
  }
}

/** Reads one moof and appends a Fragment per traf to the matching track. */
function readMoof(
  moof: Uint8Array,
  moofStart: number,
  limit: number,
  tsOffset: number,
  state: StreamState,
  ctx: DemuxContext,
): void {
  const v = view(moof);
  const moofEnd = moofStart + moof.length;
  for (const traf of children(moof, 8, moof.length)) {
    if (traf.type !== 'traf') continue;
    const boxes = children(moof, traf.body, traf.end);
    const tfhd = boxes.find((b) => b.type === 'tfhd');
    if (!tfhd) continue;

    const flags = v.getUint32(tfhd.body) & 0xffffff;
    let p = tfhd.body + 4;
    const trackId = v.getUint32(p);
    p += 4;
    // An absolute base offset refers to the original file, which we don't have.
    if (flags & 0x1) continue;
    const it = state.init.find((t) => t.id === trackId) ?? (state.init.length === 1 ? state.init[0] : undefined);
    if (!it) continue;
    const track = state.target.get(it)!;
    const map = state.entryMap.get(it)!;

    let sdi = it.trex.sdi;
    let defDur = it.trex.dur;
    let defSize = it.trex.size;
    let defFlags = it.trex.flags;
    if (flags & 0x2) {
      sdi = v.getUint32(p);
      p += 4;
    }
    if (flags & 0x8) {
      defDur = v.getUint32(p);
      p += 4;
    }
    if (flags & 0x10) {
      defSize = v.getUint32(p);
      p += 4;
    }
    if (flags & 0x20) defFlags = v.getUint32(p);
    const entry = map[sdi - 1] ?? map[0]!;

    const tfdt = boxes.find((b) => b.type === 'tfdt');
    let time = 0;
    if (tfdt) time = moof[tfdt.body] === 1 ? Number(v.getBigUint64(tfdt.body + 4)) : v.getUint32(tfdt.body + 4);

    const conv = it.scale === track.scale ? (x: number) => x : (x: number) => Math.round((x * track.scale) / it.scale);
    const shift = Math.round(tsOffset * track.scale);

    const samples: Sample[] = [];
    let ptr: number | null = null;
    let complete = true;
    for (const trun of boxes) {
      if (trun.type !== 'trun' || !complete) continue;
      const ver = moof[trun.body]!;
      const tf = v.getUint32(trun.body) & 0xffffff;
      const count = v.getUint32(trun.body + 4);
      let q = trun.body + 8;
      if (tf & 0x1) {
        ptr = moofStart + v.getInt32(q);
        q += 4;
      } else if (ptr === null) {
        ptr = moofEnd + 8;
      }
      let firstFlags: number | undefined;
      if (tf & 0x4) {
        firstFlags = v.getUint32(q);
        q += 4;
      }
      const per = (tf & 0x100 ? 4 : 0) + (tf & 0x200 ? 4 : 0) + (tf & 0x400 ? 4 : 0) + (tf & 0x800 ? 4 : 0);
      // `per` can be 0 (all defaults), so the box size alone doesn't bound the count.
      if (q + count * per > trun.end || count > MAX_RUN_SAMPLES) break;
      for (let i = 0; i < count; i++) {
        let dur = defDur;
        let size = defSize;
        let sf = i === 0 && firstFlags !== undefined ? firstFlags : defFlags;
        let cto = 0;
        if (tf & 0x100) {
          dur = v.getUint32(q);
          q += 4;
        }
        if (tf & 0x200) {
          size = v.getUint32(q);
          q += 4;
        }
        if (tf & 0x400) {
          sf = v.getUint32(q);
          q += 4;
        }
        if (tf & 0x800) {
          // Version 0 is formally unsigned, but writers that need negative
          // offsets put them there anyway; real offsets never reach 2^31.
          cto = v.getInt32(q);
          q += 4;
          void ver;
        }
        // The segment was cut short (abort) or points outside what we hold.
        if (ptr < moofEnd || ptr + size > limit) {
          complete = false;
          break;
        }
        const dts = conv(time) + shift;
        samples.push({
          off: ptr,
          size,
          dts,
          pts: dts + conv(cto),
          dur: conv(dur),
          key: (sf & 0x10000) === 0,
          sdi: entry,
        });
        ptr += size;
        time += dur;
      }
    }
    if (samples.length === 0) continue;
    const last = samples[samples.length - 1]!;
    track.fragments.push({
      seq: ctx.nextSeq++,
      start: samples[0]!.dts / track.scale,
      end: (last.dts + last.dur) / track.scale,
      samples,
    });
  }
}

const MAX_HEADER_BOX = 64 << 20;
/** No real segment comes close; guards against a hostile sample count. */
const MAX_RUN_SAMPLES = 200_000;

/** Walks one captured fMP4 stream and adds what it finds to ctx.tracks. */
export async function demuxMp4(stream: CapturedStream, src: number, ctx: DemuxContext): Promise<void> {
  const reader = new Reader(stream.blob, 1 << 16);
  const state: StreamState = { init: [], entryMap: new Map(), target: new Map() };

  for (const section of sections(stream.marks, reader.size)) {
    let pos = section.start;
    while (pos + 8 <= section.end) {
      const head = await reader.bytes(pos, Math.min(16, section.end - pos));
      const hv = view(head);
      let size = hv.getUint32(0);
      const type = type4(head, 4);
      if (!/^[\x20-\x7e\xa9]{4}$/.test(type)) break;
      if (size === 1) {
        if (head.length < 16) break;
        size = Number(hv.getBigUint64(8));
      } else if (size === 0) {
        size = section.end - pos;
      }
      if (size < 8) break;

      if (type === 'moov' || type === 'moof') {
        if (pos + size > section.end || size > MAX_HEADER_BOX) break;
        const box = await reader.bytes(pos, size);
        if (type === 'moov') adoptInit(state, parseInit(box), src, ctx);
        else if (state.init.length) readMoof(box, pos, section.end, tsOffsetAt(stream.marks, pos), state, ctx);
      }
      pos += size;
    }
  }

  if (stream.sequence) resequence([...state.target.values()]);
}

/** 'sequence' append mode: segments play back to back in append order. */
function resequence(tracks: Track[]): void {
  for (const track of new Set(tracks)) {
    let cursor: number | null = null;
    for (const f of [...track.fragments].sort((a, b) => a.seq - b.seq)) {
      const first = f.samples[0]!;
      const delta: number = cursor === null ? 0 : cursor - first.dts;
      for (const s of f.samples) {
        s.dts += delta;
        s.pts += delta;
      }
      const last = f.samples[f.samples.length - 1]!;
      cursor = last.dts + last.dur;
      f.start = f.samples[0]!.dts / track.scale;
      f.end = cursor / track.scale;
    }
  }
}
