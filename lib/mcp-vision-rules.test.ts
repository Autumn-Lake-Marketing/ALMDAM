import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { CAPABILITIES, pictureRole, roleDefaults, type Access, type Capability } from "./access-grant-rules";
import type { AppRole } from "./auth-rules";
import { presentMediaForRole } from "./guest-preview";
import {
  VISION_MAX_BYTES,
  VISION_MAX_EDGE,
  canOpenFile,
  seesCleanPicture,
  visionBackdrop,
  visionChain,
  visionKind,
  visionRefusal,
  type VisionFile,
} from "./mcp-vision-rules";
import { encodeVisionJpeg, visionSourceUrl } from "./mcp-vision";

const ROLES: AppRole[] = ["guest", "viewer", "contributor", "approver", "admin"];
const STATUSES = ["approved", "pending", "rejected", "restricted", "archived"];
const SOURCE = "https://res.cloudinary.com/demo/image/upload/v1/asset-library/unassigned/abc.jpg";

function access(role: AppRole, add: Capability[] = [], remove: Capability[] = []): Access {
  const caps = new Set<Capability>(roleDefaults(role));
  for (const capability of add) if (role !== "guest") caps.add(capability);
  for (const capability of remove) caps.delete(capability);
  return { role, capabilities: CAPABILITIES.filter((capability) => caps.has(capability)) };
}

function file(status: string, extra: Partial<VisionFile> = {}): VisionFile {
  return { status, expired_at: null, restriction_reason: null, purged: false, phiOpen: false, ...extra };
}

test("the clean-picture rule is the file page's rule (presentMediaForRole with pictureRole)", () => {
  const people = ROLES.flatMap((role) => [access(role), access(role, ["review_queue"]), access(role, [], ["review_queue"])]);
  for (const who of people) {
    for (const status of STATUSES) {
      for (const restriction of [null, "manual", "release_revoked", "asset_expired"]) {
        for (const expired of [null, "2026-10-01T00:00:00Z"]) {
          const item = { cloudinary_url: SOURCE, mime_type: "image/jpeg", id: "a", status, restriction_reason: restriction, expired_at: expired };
          const clean = presentMediaForRole(pictureRole(who), item).cloudinary_url === SOURCE;
          const label = `${who.role} [${who.capabilities.join(",")}] ${status} ${restriction} ${expired}`;
          assert.equal(seesCleanPicture({ status, restriction_reason: restriction, expired_at: expired }, who), clean, label);
        }
      }
    }
  }
});

test("who gets a picture, by role and grant", () => {
  const cases: { who: Access; file: VisionFile; want: ReturnType<typeof visionRefusal>; label: string }[] = [
    { label: "viewer, approved", who: access("viewer"), file: file("approved"), want: null },
    { label: "contributor, approved", who: access("contributor"), file: file("approved"), want: null },
    { label: "guest, approved (preview mark only)", who: access("guest"), file: file("approved"), want: "marked_only" },
    { label: "viewer, restricted", who: access("viewer"), file: file("restricted", { restriction_reason: "manual" }), want: "marked_only" },
    { label: "contributor, release revoked", who: access("contributor"), file: file("restricted", { restriction_reason: "release_revoked" }), want: "marked_only" },
    { label: "viewer, expired", who: access("viewer"), file: file("restricted", { restriction_reason: "asset_expired", expired_at: "2026-10-01" }), want: "marked_only" },
    { label: "approver, restricted", who: access("approver"), file: file("restricted", { restriction_reason: "manual" }), want: null },
    { label: "viewer, pending", who: access("viewer"), file: file("pending"), want: "no_access" },
    { label: "viewer + Review queue, pending", who: access("viewer", ["review_queue"]), file: file("pending"), want: null },
    { label: "viewer + Review queue, restricted (pictures as an approver)", who: access("viewer", ["review_queue"]), file: file("restricted", { restriction_reason: "manual" }), want: null },
    { label: "viewer + Review queue, archived", who: access("viewer", ["review_queue"]), file: file("archived"), want: "no_access" },
    { label: "approver without Review queue, pending", who: access("approver", [], ["review_queue"]), file: file("pending"), want: "no_access" },
    { label: "approver without Review queue, rejected", who: access("approver", [], ["review_queue"]), file: file("rejected"), want: "no_access" },
    { label: "approver without Review queue, restricted", who: access("approver", [], ["review_queue"]), file: file("restricted", { restriction_reason: "manual" }), want: null },
    { label: "approver, archived", who: access("approver"), file: file("archived"), want: null },
    { label: "contributor, archived", who: access("contributor"), file: file("archived"), want: "no_access" },
    { label: "admin, rejected and deleted", who: access("admin"), file: file("rejected", { purged: true }), want: "purged" },
    { label: "admin, open privacy flag", who: access("admin"), file: file("pending", { phiOpen: true }), want: "privacy_flag" },
    { label: "viewer, approved with an open privacy flag", who: access("viewer"), file: file("approved", { phiOpen: true }), want: "privacy_flag" },
    { label: "viewer, pending with a privacy flag: no access comes first", who: access("viewer"), file: file("pending", { phiOpen: true }), want: "no_access" },
  ];
  for (const row of cases) assert.equal(visionRefusal(row.file, row.who), row.want, row.label);
});

test("opening a file follows the file page", () => {
  assert.equal(canOpenFile("approved", access("viewer")), true);
  assert.equal(canOpenFile("restricted", access("viewer")), true, "viewers open restricted files (with a mark)");
  assert.equal(canOpenFile("pending", access("contributor")), false);
  assert.equal(canOpenFile("archived", access("admin")), true);
});

test("the chain always caps both sides and never asks for the original", () => {
  const rows: [string, string, string | null][] = [
    ["image/jpeg", "a.jpg", "c_limit,w_768,h_768,f_jpg,q_85"],
    ["image/png", "logo.png", "c_limit,w_768,h_768,f_png"],
    ["image/svg+xml", "logo.svg", "c_limit,w_768,h_768,f_png"],
    ["image/heic", "phone.heic", "c_limit,w_768,h_768,f_png"],
    ["application/pdf", "flyer.pdf", "pg_1,c_limit,w_768,h_768,f_png"],
    ["application/postscript", "logo.ai", "pg_1,c_limit,w_768,h_768,f_png"],
    ["video/mp4", "clip.mp4", "c_limit,w_768,h_768,f_jpg,q_85"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "notes.docx", null],
    ["application/zip", "kit.zip", null],
  ];
  for (const [mime, name, want] of rows) {
    assert.equal(visionChain(mime, name), want, `${mime} ${name}`);
    if (want) assert.ok(want.includes(`w_${VISION_MAX_EDGE},h_${VISION_MAX_EDGE}`));
  }
  assert.equal(visionKind("video/quicktime", "a.mov"), "video_still");
  assert.equal(visionKind("application/pdf", "a.pdf"), "first_page");
});

test("source URL: the chain goes after /upload/, a stale signature is dropped, videos ask for a still", () => {
  assert.equal(
    visionSourceUrl("https://res.cloudinary.com/demo/image/upload/s--abcdefgh--/v1/x/y.png", "image/png", "y.png"),
    "https://res.cloudinary.com/demo/image/upload/c_limit,w_768,h_768,f_png/v1/x/y.png",
  );
  assert.equal(
    visionSourceUrl("https://res.cloudinary.com/demo/video/upload/v1/x/clip.mp4", "video/mp4", "clip.mp4"),
    "https://res.cloudinary.com/demo/video/upload/c_limit,w_768,h_768,f_jpg,q_85/v1/x/clip.jpg",
  );
  assert.equal(visionSourceUrl("", "image/jpeg", "a.jpg"), null, "no stored copy, no picture");
  assert.equal(visionSourceUrl("/brand/logo.png", "image/png", "logo.png"), null, "not a delivery URL");
  assert.equal(visionSourceUrl(SOURCE, "application/zip", "a.zip"), null);
});

test("backdrop: light art goes on dark grey, everything else on white", () => {
  assert.deepEqual(visionBackdrop(0.95), { r: 51, g: 51, b: 51 });
  assert.deepEqual(visionBackdrop(0.3), { r: 255, g: 255, b: 255 });
  assert.deepEqual(visionBackdrop(null), { r: 255, g: 255, b: 255 });
});

// ---------------------------------------------------------------------------
// The encoder (real Sharp)
// ---------------------------------------------------------------------------

function noise(width: number, height: number, channels: 3 | 4 = 3): Buffer {
  const data = Buffer.alloc(width * height * channels);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed & 0xff;
  }
  return data;
}

async function decoded(bytes: Buffer) {
  const meta = await sharp(bytes).metadata();
  return { format: meta.format, width: meta.width ?? 0, height: meta.height ?? 0, exif: meta.exif, icc: meta.icc };
}

test("a big photo comes back as a small JPEG with no camera or location data", async () => {
  const photo = await sharp(noise(400, 300), { raw: { width: 400, height: 300, channels: 3 } })
    .resize(4000, 3000, { kernel: "nearest" })
    .jpeg({ quality: 95 })
    .withMetadata({ exif: { IFD0: { Make: "CanonTest", Artist: "Somebody" }, IFD3: { GPSLatitudeRef: "N" } } })
    .toBuffer();
  assert.ok((await sharp(photo).metadata()).exif, "the source carries EXIF");
  const out = await encodeVisionJpeg(photo);
  const meta = await decoded(out.data);
  assert.equal(meta.format, "jpeg");
  assert.deepEqual([meta.width, meta.height], [768, 576]);
  assert.deepEqual([out.width, out.height], [768, 576]);
  assert.ok(out.data.length <= VISION_MAX_BYTES, `${out.data.length} bytes`);
  assert.equal(meta.exif, undefined, "no EXIF");
  assert.ok(!out.data.includes(Buffer.from("CanonTest")), "camera text is gone");
});

test("small pictures are never enlarged; tall ones keep their shape", async () => {
  const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#336699" } }).png().toBuffer();
  const out = await encodeVisionJpeg(small);
  assert.deepEqual([out.width, out.height], [300, 200]);
  const tall = await sharp({ create: { width: 1000, height: 3000, channels: 3, background: "#996633" } }).jpeg().toBuffer();
  const tallOut = await encodeVisionJpeg(tall);
  assert.deepEqual([tallOut.width, tallOut.height], [256, 768]);
});

test("a picture that will not fit the byte cap at full size is made smaller until it does", async () => {
  const hard = await sharp(noise(2000, 2000), { raw: { width: 2000, height: 2000, channels: 3 } }).png().toBuffer();
  const full = await encodeVisionJpeg(hard);
  assert.ok(full.data.length <= VISION_MAX_BYTES, `${full.data.length} bytes`);
  assert.equal(Math.max(full.width, full.height), VISION_MAX_EDGE);
  // Random noise barely compresses: with a tighter cap the encoder has to step down in size.
  const lowest = await sharp(hard).resize(VISION_MAX_EDGE, VISION_MAX_EDGE).jpeg({ quality: 60, mozjpeg: true }).toBuffer();
  const cap = lowest.length - 1;
  const smaller = await encodeVisionJpeg(hard, cap);
  assert.ok(smaller.data.length <= cap, `${smaller.data.length} bytes`);
  assert.ok(smaller.width < VISION_MAX_EDGE, `stepped down to ${smaller.width}`);
  await assert.rejects(encodeVisionJpeg(hard, 1000), /over the size cap/, "never sends anything over the cap");
});

test("see-through logos: white art lands on dark grey, dark art on white", async () => {
  const logo = (fill: string) =>
    sharp({ create: { width: 800, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 400, height: 200, channels: 4, background: fill } }, left: 200, top: 100 }])
      .png()
      .toBuffer();
  for (const [fill, corner] of [
    ["#ffffff", 51],
    ["#751c1b", 255],
  ] as const) {
    const out = await encodeVisionJpeg(await logo(fill));
    const { data, info } = await sharp(out.data).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[(y * info.width + x) * info.channels];
    assert.ok(Math.abs(at(2, 2) - corner) <= 3, `${fill}: corner ${at(2, 2)}`);
    const centre = at(Math.floor(info.width / 2), Math.floor(info.height / 2));
    assert.ok(Math.abs(centre - corner) > 60, `${fill}: the art stands out from the backdrop (${centre})`);
  }
});

test("the in-house engine can make every picture chain (files kept only in R2 have no Cloudinary to fall back on)", async () => {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { parseCloudinaryChain } = await import("./image-ops");
  const { runImageJob } = await import("./image-engine");
  const fixture = (name: string) => readFileSync(path.join(__dirname, "test-fixtures", name));
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400"><rect x="100" y="100" width="1000" height="200" fill="#751c1b"/></svg>`);
  const rows: [string, string, string, Buffer][] = [
    ["CMYK photo", "image/jpeg", "photo.jpg", fixture("cmyk.jpg")],
    ["8000 px logo", "image/png", "logo.png", fixture("logo-text-8000.png")],
    ["orange PDF logo", "application/pdf", "logo.pdf", fixture("logo-orange.pdf")],
    ["white PDF logo", "application/pdf", "logo-white.pdf", fixture("logo-white.pdf")],
    ["SVG", "image/svg+xml", "mark.svg", svg],
  ];
  for (const [label, mime, filename, bytes] of rows) {
    const chain = visionChain(mime, filename)!;
    const job = parseCloudinaryChain(chain, { mime, extension: filename.split(".").pop() });
    assert.ok(job, `${label}: the engine reads ${chain}`);
    const made = await runImageJob(bytes, mime, job);
    assert.ok(Math.max(made.width ?? 0, made.height ?? 0) <= VISION_MAX_EDGE, `${label}: ${made.width}×${made.height}`);
    const out = await encodeVisionJpeg(made.bytes);
    assert.ok(Math.max(out.width, out.height) <= VISION_MAX_EDGE && out.data.length <= VISION_MAX_BYTES, label);
    if (label === "white PDF logo") {
      const { data } = await sharp(out.data).raw().toBuffer({ resolveWithObject: true });
      assert.ok(data[0] < 80, "white art lands on dark grey, so it can be seen");
    }
  }
});
