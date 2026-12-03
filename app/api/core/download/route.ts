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
  buildCoreDownloads,
  DownloadError,
  parseDownloadVariant,
  type DownloadVariant,
} from "@/lib/core-generate";

export const runtime = "nodejs";
export const maxDuration = 60;

function asciiFilename(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
}

function parseItem(
  raw: unknown,
): { kitId: string; variant: DownloadVariant; size: DownloadSize; format: DownloadFormat } | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const kitRaw = row.kitId ?? row.kit_id ?? row.kit;
  const kitId = typeof kitRaw === "string" ? kitRaw : "";
  if (!isUuid(kitId)) return null;
  const variant = parseDownloadVariant(typeof row.variant === "string" ? row.variant : null);
  const size = parseDownloadSize(typeof row.size === "string" ? row.size : null);
  const format = parseDownloadFormat(typeof row.format === "string" ? row.format : null);
  if (!variant || !size || !format) return null;
  return { kitId, variant, size, format };
}

export async function POST(request: Request) {
  const guest = await denyGuestDownload();
  if (guest) return guest;
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const off = await coreTurnedOff();
  if (off) return off;
  const body = (await request.json().catch(() => null)) as unknown;
  const rawItems =
    body && typeof body === "object" && Array.isArray((body as { items?: unknown }).items)
      ? (body as { items: unknown[] }).items
      : null;
  if (!rawItems || rawItems.length === 0) {
    return NextResponse.json({ error: "Add at least one download." }, { status: 400 });
  }
  const items: { kitId: string; variant: DownloadVariant; size: DownloadSize; format: DownloadFormat }[] = [];
  for (const raw of rawItems) {
    const item = parseItem(raw);
    if (!item) {
      return NextResponse.json({ error: "Each item needs kit, variant, size, and format." }, { status: 400 });
    }
    items.push(item);
  }
  try {
    const file = await buildCoreDownloads(items, auth.role);
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "core.download",
      entityType: "core_kit",
      entityId: items.length === 1 ? items[0].kitId : null,
      summary: items.length === 1 ? "Downloaded a Branding kit" : "Downloaded Branding kits",
      count: items.length,
    });
    return new NextResponse(new Uint8Array(file.body), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${asciiFilename(file.filename)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof DownloadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
