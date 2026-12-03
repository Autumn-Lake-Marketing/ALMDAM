/**
 * Incremental SHA-256 with a state that can be saved and restored. Web Crypto only hashes a
 * whole buffer, which cannot hold a 100 GB file, and Node's hash cannot be carried from one
 * function run to the next (Dropbox jobs). Pure TypeScript, no dependencies.
 */

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/** Saved state: eight words, the unprocessed tail (hex, < 64 bytes), and total bytes so far. */
export type Sha256State = { h: number[]; tail: string; length: number };

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function fromHex(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error("Invalid hash state.");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export class Sha256 {
  private h = new Uint32Array(INIT);
  private block = new Uint8Array(64);
  private blockLength = 0;
  private total = 0;
  private w = new Int32Array(64);

  static restore(state: Sha256State): Sha256 {
    const hash = new Sha256();
    if (!Array.isArray(state.h) || state.h.length !== 8) throw new Error("Invalid hash state.");
    if (!Number.isSafeInteger(state.length) || state.length < 0) throw new Error("Invalid hash state.");
    const tail = fromHex(state.tail);
    if (tail.length >= 64 || tail.length !== state.length % 64) throw new Error("Invalid hash state.");
    for (let i = 0; i < 8; i++) hash.h[i] = state.h[i] >>> 0;
    hash.block.set(tail);
    hash.blockLength = tail.length;
    hash.total = state.length;
    return hash;
  }

  save(): Sha256State {
    return { h: Array.from(this.h), tail: toHex(this.block.subarray(0, this.blockLength)), length: this.total };
  }

  get bytesHashed(): number {
    return this.total;
  }

  update(data: Uint8Array): this {
    let offset = 0;
    this.total += data.length;
    if (this.blockLength > 0) {
      const take = Math.min(64 - this.blockLength, data.length);
      this.block.set(data.subarray(0, take), this.blockLength);
      this.blockLength += take;
      offset = take;
      if (this.blockLength === 64) {
        this.compress(this.block, 0, 64);
        this.blockLength = 0;
      }
    }
    const whole = offset + Math.floor((data.length - offset) / 64) * 64;
    if (whole > offset) {
      this.compress(data, offset, whole);
      offset = whole;
    }
    if (offset < data.length) {
      this.block.set(data.subarray(offset), 0);
      this.blockLength = data.length - offset;
    }
    return this;
  }

  /** Lowercase hex digest. The object should not be used afterwards. */
  digestHex(): string {
    const bitsHigh = Math.floor(this.total / 0x20000000);
    const bitsLow = ((this.total % 0x20000000) * 8) >>> 0;
    const pad = new Uint8Array(this.blockLength < 56 ? 64 - this.blockLength : 128 - this.blockLength);
    pad[0] = 0x80;
    const lengthBytes = new Uint8Array(8);
    const view = new DataView(lengthBytes.buffer);
    view.setUint32(0, bitsHigh >>> 0);
    view.setUint32(4, bitsLow);
    const total = this.total;
    this.update(pad.subarray(0, pad.length - 8));
    this.update(lengthBytes);
    this.total = total;
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outView.setUint32(i * 4, this.h[i]);
    return toHex(out);
  }

  /** Compresses every 64-byte block in data[offset, end). */
  private compress(data: Uint8Array, offset: number, end: number): void {
    const w = this.w;
    const H = this.h;
    let h0 = H[0] | 0;
    let h1 = H[1] | 0;
    let h2 = H[2] | 0;
    let h3 = H[3] | 0;
    let h4 = H[4] | 0;
    let h5 = H[5] | 0;
    let h6 = H[6] | 0;
    let h7 = H[7] | 0;
    for (let p = offset; p < end; p += 64) {
      for (let i = 0; i < 16; i++) {
        const j = p + i * 4;
        w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
      }
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15];
        const y = w[i - 2];
        const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0;
      h1 = (h1 + b) | 0;
      h2 = (h2 + c) | 0;
      h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0;
      h5 = (h5 + f) | 0;
      h6 = (h6 + g) | 0;
      h7 = (h7 + h) | 0;
    }
    H[0] = h0;
    H[1] = h1;
    H[2] = h2;
    H[3] = h3;
    H[4] = h4;
    H[5] = h5;
    H[6] = h6;
    H[7] = h7;
  }
}
