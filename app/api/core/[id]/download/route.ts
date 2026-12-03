import { NextResponse } from "next/server";
import { denyGuestDownload, requireRole } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { coreTurnedOff } from "@/lib/core-api";
import { isUuid } from "@/lib/assets";
import {
  parseDownloadFormat,
  parseDownloadSize,
  type DownloadFormat,
  type DownloadSize,
} from "@/lib/core-download";
import {
  buildCoreDownload,
  buildCoreDownloadBatch,
  DownloadError,
  parseDownloadVariant,
  type DownloadVariant,
} from "@/lib/core-generate";

export const runtime = "nodejs";
export const maxDuration = 60;

function asciiFilename(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
}

function fileResponse(
  file: { body: Buffer; filename: string; contentType: string },
  preview = false,
) {
  return new NextResponse(new Uint8Array(file.body), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `${preview ? "inline" : "attachment"}; filename="${asciiFilename(file.filename)}"`,
      "Cache-Control": "no-store",
    },
  });
}

function parseItem(raw: unknown): { variant: DownloadVariant; size: DownloadSize; format: DownloadFormat } | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const variant = parseDownloadVariant(typeof row.variant === "string" ? row.variant : null);
  const size = parseDownloadSize(typeof row.size === "string" ? row.size : null);
  const format = parseDownloadFormat(typeof row.format === "string" ? row.format : null);
  if (!variant || !size || !format) return null;
  return { variant, size, format };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guest = await denyGuestDownload();
  if (guest) return guest;
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
  const url = new URL(request.url);
  const variant = parseDownloadVariant(url.searchParams.get("variant"));
  const size = parseDownloadSize(url.searchParams.get("size"));
  const format = parseDownloadFormat(url.searchParams.get("format"));
  const preview = url.searchParams.get("preview") === "1";
  if (!variant) return NextResponse.json({ error: "Pick a variant." }, { status: 400 });
  if (!size) return NextResponse.json({ error: "Pick a size." }, { status: 400 });
  if (!format) return NextResponse.json({ error: "Pick a format." }, { status: 400 });
  try {
    const file = await buildCoreDownload(id, variant, size, format, auth.role);
    if (!preview) {
      logAudit({
        actorUserId: auth.id,
        actorEmail: auth.email,
        action: "core.download",
        entityType: "core_kit",
        entityId: id,
        summary: "Downloaded a Branding kit",
      });
    }
    return fileResponse(file, preview);
  } catch (err) {
    if (err instanceof DownloadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const guest = await denyGuestDownload();
  if (guest) return guest;
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown Branding kit." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as unknown;
  const rawItems =
    body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)
      ? (body as { items: unknown[] }).items
      : null;
  if (!rawItems || rawItems.length === 0) {
    return NextResponse.json({ error: "Add at least one download." }, { status: 400 });
  }
  const items: { variant: DownloadVariant; size: DownloadSize; format: DownloadFormat }[] = [];
  for (const raw of rawItems) {
    const item = parseItem(raw);
    if (!item) {
      return NextResponse.json({ error: "Each item needs variant, size, and format." }, { status: 400 });
    }
    items.push(item);
  }
  try {
    const file = await buildCoreDownloadBatch(id, items, auth.role);
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "core.download",
      entityType: "core_kit",
      entityId: id,
      summary: "Downloaded a Branding kit",
      count: items.length,
    });
    return fileResponse(file);
  } catch (err) {
    if (err instanceof DownloadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
