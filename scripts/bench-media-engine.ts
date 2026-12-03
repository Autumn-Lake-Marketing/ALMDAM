/**
 * Cold vs warm latency of the in-house image engine.
 *
 *   npm run bench:media                       # local: synthetic originals, in-memory cache
 *   npm run bench:media -- --runs 5
 *   npm run bench:media -- --asset <asset id> # real R2: that file's original and derived/ cache
 *
 * Cold = read the original, run Sharp (or PDFium), write the derivative to the cache.
 * Warm = read the stored derivative back. With --asset, each cold run first deletes that one
 * derivative from R2 (derived/ only; the original is never touched) so it is really cold.
 * Needs DATABASE_URL and the R2 settings for --asset. Prints timings only, never keys or URLs.
 */
import { loadEnvConfig } from "@next/env";
import sharp from "sharp";

const USAGE = `Usage: npm run bench:media -- [--runs N] [--asset <asset id>]`;

type Case = { name: string; chain: string; ext: string };

const PHOTO_CASES: Case[] = [
  { name: "Library grid", chain: "t_almdam_grid", ext: "jpg" },
  { name: "Asset page preview", chain: "t_almdam_detail", ext: "jpg" },
  { name: "Lightbox 2560", chain: "c_limit,w_2560,f_auto,q_auto:good", ext: "jpg" },
  { name: "Instagram 4:5 download", chain: "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb/fl_attachment:Bench-social-4-5", ext: "jpg" },
  { name: "Print 300 dpi download", chain: "c_limit,w_3508,h_3508/f_jpg,q_95/dn_300/cs_srgb/fl_attachment:Bench-print-300", ext: "jpg" },
  {
    name: "Share link, corner watermark",
    chain:
      "c_limit,w_1600,f_jpg,q_80/l_text:Arial_42_bold:Autumn%20Lake,co_rgb:ffffff,e_outline:outer:10:0,o_90,g_south_east,x_24,y_24/l_text:Arial_36_bold:Autumn%20Lake,co_rgb:1c1917,o_90,g_south_east,x_24,y_24",
    ext: "jpg",
  },
  {
    name: "Restricted preview (tiled tree)",
    chain:
      "t_almdam_detail/c_limit,w_1200,q_auto:low/l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21,e_colorize:100,co_rgb:ffffff,fl_relative,w_0.12,o_22,a_-30,x_17,y_3,fl_tiled",
    ext: "jpg",
  },
];

const LOGO_CASES: Case[] = [
  { name: "Brand template print logo (trim + tint)", chain: "c_limit,w_3000,h_3000,f_png,fl_png32/e_trim/e_colorize:100,co_rgb:f36329/f_png,fl_png32", ext: "png" },
  { name: "Core 2400 px at 300 dpi", chain: "c_scale,w_2400/c_limit,w_8000,h_8000,f_png/dn_300", ext: "png" },
];

const PDF_CASES: Case[] = [
  { name: "PDF grid (page 1)", chain: "t_almdam_grid/f_png", ext: "pdf" },
  { name: "PDF preview (page 1)", chain: "t_almdam_detail/f_png", ext: "pdf" },
];

function arg(name: string): string | null {
  const at = process.argv.indexOf(name);
  return at >= 0 ? (process.argv[at + 1] ?? null) : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function row(name: string, size: string, cold: number[], warm: number[], bytes: number): string {
  const c = median(cold);
  const w = median(warm);
  return `${name.padEnd(42)} ${size.padEnd(11)} ${`${c.toFixed(0)} ms`.padStart(9)} ${`${w.toFixed(1)} ms`.padStart(9)} ${`${(bytes / 1024).toFixed(0)} KB`.padStart(8)}`;
}

function minimalPdf(): Buffer {
  const stream = "1 0.4 0 rg 72 72 468 648 re f 0.46 0.11 0.1 rg 144 300 324 200 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

/** Photo-like test picture: a gradient, a few hundred shapes, and light grain (a real JPEG size). */
async function syntheticPhoto(width: number, height: number): Promise<Buffer> {
  const shapes = Array.from(
    { length: 300 },
    (_, i) => `<circle cx="${(i * 197) % width}" cy="${(i * 331) % height}" r="${40 + ((i * 13) % 200)}" fill="hsl(${(i * 37) % 360},60%,50%)" opacity="0.6"/>`,
  ).join("");
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop offset="0" stop-color="#2b5876"/><stop offset="1" stop-color="#d9a066"/></linearGradient></defs><rect width="${width}" height="${height}" fill="url(#g)"/>${shapes}</svg>`;
  const grain = await sharp({ create: { width, height, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 12 } } })
    .png()
    .toBuffer();
  return sharp(Buffer.from(svg)).composite([{ input: grain, blend: "overlay" }]).jpeg({ quality: 90 }).toBuffer();
}

async function syntheticLogo(): Promise<Buffer> {
  const svg = `<svg width="8000" height="4500" xmlns="http://www.w3.org/2000/svg"><circle cx="2400" cy="2250" r="1500" fill="#000"/><rect x="4200" y="1500" width="3000" height="1500" fill="#000"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function local(runs: number): Promise<void> {
  const { runImageJob } = await import("../lib/image-engine");
  const { ensureDerived, memoryDerivedStore, parseCloudinaryChain } = await import("../lib/image-ops");
  const sources = [
    { label: "24 MP JPEG photo (6000 × 4000)", mime: "image/jpeg", bytes: await syntheticPhoto(6000, 4000), cases: PHOTO_CASES },
    { label: "36 MP PNG logo (8000 × 4500)", mime: "image/png", bytes: await syntheticLogo(), cases: LOGO_CASES },
    { label: "US Letter PDF", mime: "application/pdf", bytes: minimalPdf(), cases: PDF_CASES },
  ];
  console.log("Local bench: synthetic originals, in-memory cache (warm = cache read only; R2 adds its own round trip).");
  console.log(`${"Transform".padEnd(42)} ${"Output".padEnd(11)} ${"cold".padStart(9)} ${"warm".padStart(9)} ${"size".padStart(8)}`);
  for (const source of sources) {
    console.log(`\n${source.label}, ${(source.bytes.length / 1024 / 1024).toFixed(1)} MB`);
    for (const item of source.cases) {
      const job = parseCloudinaryChain(item.chain, { mime: source.mime, extension: item.ext });
      if (!job) throw new Error(`Unparsed chain: ${item.name}`);
      const cold: number[] = [];
      const warm: number[] = [];
      let size = "";
      let bytes = 0;
      for (let i = 0; i < runs; i++) {
        const store = memoryDerivedStore();
        const key = `derived/${"0".repeat(40)}/${String(i).padStart(64, "0")}.${job.format}`;
        let started = performance.now();
        await ensureDerived(store, key, async () => {
          const out = await runImageJob(source.bytes, source.mime, job);
          size = `${out.width}×${out.height}`;
          bytes = out.bytes.length;
          return { bytes: out.bytes, contentType: out.contentType };
        });
        cold.push(performance.now() - started);
        started = performance.now();
        const hit = await ensureDerived(store, key, async () => {
          throw new Error("should be cached");
        });
        warm.push(performance.now() - started);
        if (hit.cache !== "hit") throw new Error("cache miss on the second read");
      }
      console.log(row(item.name, size, cold, warm, bytes));
    }
  }
}

async function againstR2(assetId: string, runs: number): Promise<void> {
  const { db } = await import("../lib/db");
  const { loadEngineSource, derivedBytes, derivedKeyFor } = await import("../lib/media-engine-server");
  const { parseCloudinaryChain } = await import("../lib/image-ops");
  const { deleteObject } = await import("../lib/r2");
  const { rows } = await db().query<{ cloudinary_public_id: string }>(
    `select cloudinary_public_id from asset_library.assets where id = $1::uuid`,
    [assetId],
  );
  if (!rows[0]) throw new Error("No such asset.");
  const source = await loadEngineSource(assetId, [rows[0].cloudinary_public_id]);
  if (!source?.r2Key) throw new Error("That file has no original in R2.");
  const cases = source.mime === "application/pdf" ? PDF_CASES : source.mime === "image/png" ? [...PHOTO_CASES, ...LOGO_CASES] : PHOTO_CASES;
  console.log(`R2 bench: asset ${assetId} (${source.mime}, ${source.originalBytes ? `${(source.originalBytes / 1024 / 1024).toFixed(1)} MB` : "size unknown"})`);
  console.log("Cold = R2 read of the original + engine + R2 write. Warm = R2 read of the stored derivative.");
  console.log(`${"Transform".padEnd(42)} ${"Output".padEnd(11)} ${"cold".padStart(9)} ${"warm".padStart(9)} ${"size".padStart(8)}`);
  for (const item of cases) {
    const job = parseCloudinaryChain(item.chain, { mime: source.mime, extension: item.ext });
    if (!job) continue;
    const key = derivedKeyFor(source, job);
    const cold: number[] = [];
    const warm: number[] = [];
    let bytes = 0;
    let size = "";
    for (let i = 0; i < runs; i++) {
      await deleteObject(key).catch(() => undefined);
      let started = performance.now();
      const made = await derivedBytes(source, job);
      cold.push(performance.now() - started);
      if (made.cache !== "miss") throw new Error("expected a cold run");
      bytes = made.bytes.length;
      const meta = await sharp(made.bytes).metadata();
      size = `${meta.width}×${meta.height}`;
      started = performance.now();
      const again = await derivedBytes(source, job);
      warm.push(performance.now() - started);
      if (again.cache !== "hit") throw new Error("expected a cache hit");
    }
    console.log(row(item.name, size, cold, warm, bytes));
  }
  await db().end();
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  loadEnvConfig(process.cwd());
  const runs = Math.max(1, Math.min(20, Number(arg("--runs") ?? 3) || 3));
  const asset = arg("--asset");
  if (asset) await againstR2(asset, runs);
  else await local(runs);
}

main().catch((error: unknown) => {
  console.error("[bench-media]", error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
