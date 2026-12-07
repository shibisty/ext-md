// Random-access reads over a Blob with one cached window, so walking box
// headers doesn't cost one async Blob read each.

export class Reader {
  private win = new Uint8Array(0);
  private winOff = 0;

  constructor(
    readonly blob: Blob,
    private readonly windowSize = 1 << 20,
  ) {}

  get size(): number {
    return this.blob.size;
  }

  /**
   * Bytes [off, off+len). The returned view is only valid until the next
   * call — copy it (slice) if it must survive.
   */
  async bytes(off: number, len: number): Promise<Uint8Array> {
    if (off < 0 || len < 0 || off + len > this.size) throw new RangeError('read past end of stream');
    const rel = off - this.winOff;
    if (rel >= 0 && rel + len <= this.win.length) return this.win.subarray(rel, rel + len);
    const n = Math.min(Math.max(len, this.windowSize), this.size - off);
    this.win = new Uint8Array(await this.blob.slice(off, off + n).arrayBuffer());
    this.winOff = off;
    return this.win.subarray(0, len);
  }
}

export function view(u8: Uint8Array): DataView {
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
}

export function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
