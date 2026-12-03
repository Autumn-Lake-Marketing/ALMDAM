import "server-only";

/** CRC-32 (ISO 3309) for ZIP STORE entries. */
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32Update(crc: number, buf: Uint8Array): number {
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return crc >>> 0;
}

function crc32(buf: Uint8Array): number {
  return (crc32Update(0xffffffff, buf) ^ 0xffffffff) >>> 0;
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n & 0xffff, 0);
  return b;
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0, 0);
  return b;
}

function uniqueName(used: Set<string>, filename: string): string {
  const base = filename.replace(/[/\\]/g, "_").trim() || "file";
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  let n = 2;
  for (;;) {
    const candidate = `${stem} (${n})${ext}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
    n += 1;
  }
}

/** Uncompressed ZIP of in-memory files. Already-compressed media is STORED. */
export function zipBuffers(files: { filename: string; data: Buffer }[]): Buffer {
  const used = new Set<string>();
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const data = file.data;
    const name = uniqueName(used, file.filename);
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const flags = 0x0800; // UTF-8
    const local = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      u16(20),
      u16(flags),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(nameBuf.length),
      u16(0),
      nameBuf,
      data,
    ]);
    chunks.push(local);
    central.push(
      Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x01, 0x02]),
        u16(20),
        u16(20),
        u16(flags),
        u16(0),
        u16(0),
        u16(0),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(nameBuf.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBuf,
      ]),
    );
    offset += local.length;
  }

  const cd = Buffer.concat(central);
  const eocd = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    u16(0),
    u16(0),
    u16(central.length),
    u16(central.length),
    u32(cd.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...chunks, cd, eocd]);
}

export type ZipStreamEntry = {
  id: string;
  filename: string;
  body: ReadableStream<Uint8Array>;
};

/**
 * STORE-method ZIP streamed one open body at a time.
 * Local headers use a data descriptor so file bytes are forwarded as they arrive
 * instead of buffered into one archive. `onStored` runs after each file is fully written.
 */
export function zipStoreStream(
  files: ZipStreamEntry[],
  onStored?: (id: string, bytes: number) => void,
): ReadableStream<Uint8Array> {
  let fileIndex = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let crc = 0xffffffff;
  let size = 0;
  let offset = 0;
  let nameBuf = Buffer.alloc(0);
  let localHeaderLength = 0;
  let currentId = "";
  const central: Buffer[] = [];
  const used = new Set<string>();
  type Phase = "local" | "data" | "descriptor" | "central" | "done";
  let phase: Phase = files.length === 0 ? "central" : "local";

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (phase === "done") {
          controller.close();
          return;
        }
        if (phase === "central") {
          const cd = Buffer.concat(central);
          const eocd = Buffer.concat([
            Buffer.from([0x50, 0x4b, 0x05, 0x06]),
            u16(0),
            u16(0),
            u16(central.length),
            u16(central.length),
            u32(cd.length),
            u32(offset),
            u16(0),
          ]);
          controller.enqueue(new Uint8Array(Buffer.concat([cd, eocd])));
          phase = "done";
          controller.close();
          return;
        }
        if (phase === "local") {
          const file = files[fileIndex];
          currentId = file.id;
          const name = uniqueName(used, file.filename);
          nameBuf = Buffer.from(name, "utf8");
          const flags = 0x0808;
          const local = Buffer.concat([
            Buffer.from([0x50, 0x4b, 0x03, 0x04]),
            u16(20),
            u16(flags),
            u16(0),
            u16(0),
            u16(0),
            u32(0),
            u32(0),
            u32(0),
            u16(nameBuf.length),
            u16(0),
            nameBuf,
          ]);
          localHeaderLength = local.length;
          crc = 0xffffffff;
          size = 0;
          reader = file.body.getReader();
          controller.enqueue(new Uint8Array(local));
          phase = "data";
          return;
        }
        if (phase === "data") {
          let next = await reader!.read();
          while (!next.done && (!next.value || next.value.byteLength === 0)) {
            next = await reader!.read();
          }
          if (!next.done) {
            const chunk = next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value);
            crc = crc32Update(crc, chunk);
            size += chunk.byteLength;
            controller.enqueue(chunk);
            return;
          }
          phase = "descriptor";
        }
        if (phase === "descriptor") {
          const finalCrc = (crc ^ 0xffffffff) >>> 0;
          const descriptor = Buffer.concat([
            Buffer.from([0x50, 0x4b, 0x07, 0x08]),
            u32(finalCrc),
            u32(size),
            u32(size),
          ]);
          central.push(
            Buffer.concat([
              Buffer.from([0x50, 0x4b, 0x01, 0x02]),
              u16(20),
              u16(20),
              u16(0x0808),
              u16(0),
              u16(0),
              u16(0),
              u32(finalCrc),
              u32(size),
              u32(size),
              u16(nameBuf.length),
              u16(0),
              u16(0),
              u16(0),
              u16(0),
              u32(0),
              u32(offset),
              nameBuf,
            ]),
          );
          offset += localHeaderLength + size + descriptor.length;
          const storedId = currentId;
          const storedSize = size;
          reader = null;
          fileIndex += 1;
          controller.enqueue(new Uint8Array(descriptor));
          onStored?.(storedId, storedSize);
          phase = fileIndex >= files.length ? "central" : "local";
        }
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      void reader?.cancel().catch(() => undefined);
    },
  });
}

/** A small in-memory entry body (README.txt). */
export function textEntryBody(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Stream a remote file into a ZIP entry, opening the request only when the ZIP reaches it. */
export function lazyRemoteBody(url: string, onFail?: (status: number | null) => void): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!reader) {
          // Short-lived storage links only (R2 or Supabase); never a Cloudinary URL.
          const res = await fetch(url);
          if (!res.ok || !res.body) {
            onFail?.(res.status);
            controller.error(new Error("One file could not be downloaded."));
            return;
          }
          reader = res.body.getReader();
        }
        const chunk = await reader.read();
        if (chunk.done) controller.close();
        else controller.enqueue(chunk.value);
      } catch (error) {
        onFail?.(null);
        controller.error(error);
      }
    },
    async cancel() {
      await reader?.cancel();
    },
  });
}
