import { after, NextResponse } from "next/server";
import { authenticateAiConnection } from "@/lib/ai-access";
import { logAiToolCall } from "@/lib/ai-audit";
import { downloadTicketKey, verifyDownloadTicket } from "@/lib/ai-download-ticket";
import { hasLevel } from "@/lib/ai-levels";
import { canDownload, hasRole } from "@/lib/auth-rules";
import { exportAnalyticsCsv } from "@/lib/analytics";
import { logAudit } from "@/lib/audit";
import { CORE_TURNED_OFF } from "@/lib/core-api";
import { parseDownloadFormat, parseDownloadSize } from "@/lib/core-download";
import { buildCoreDownload, DownloadError, parseDownloadVariant } from "@/lib/core-generate";
import { logDownloadEvent } from "@/lib/download-presets-db";
import { analyticsEnabled, coreAssetsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { resolveStaffDownload } from "@/lib/staff-download";
import { getToolSwitches } from "@/lib/ai-tool-switches";

/** The tool that makes each kind of link. Turning that tool off also stops links it already made. */
const TICKET_TOOL = { asset: "get_download_link", core: "get_core_download", analytics: "export_analytics" } as const;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * A download link an AI tool made (get_download_link, get_core_download, export_analytics). Public in proxy.ts:
 * the signed ticket is the capability, and it expires 10 minutes after it was made.
 *
 * Opening it checks everything again as the person who connected the AI app: the AI connector
 * is on, the connection is live, the person is active, may still use Read, and may download, and
 * the tool that made the link has not been turned off for their role or this connection since.
 * Then it runs the same decision as the staff download (`resolveStaffDownload`) or the Core
 * download (`buildCoreDownload`), logs the download as that person, and redirects to the signed
 * file (or sends the generated Core file). An Analytics export needs the Admin level and role
 * again and Analytics on, and sends the same CSV as GET /api/analytics/export. Nothing is cached.
 */
function refuse(status: number, error: string, extra?: Record<string, string>): NextResponse {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", ...extra } });
}

function asciiFilename(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
}

export async function GET(request: Request, context: { params: Promise<{ ticket: string }> }) {
  const { ticket } = await context.params;
  const key = downloadTicketKey(process.env.CRON_SECRET);
  if (!key) return refuse(503, "Download links are not set up on this server.");
  let raw = ticket;
  try {
    raw = decodeURIComponent(ticket);
  } catch {
    // Not percent-encoded; tickets are base64url and a dot.
  }
  const payload = verifyDownloadTicket(raw, key);
  // Preview links open only at /api/mcp/preview/<ticket>.
  if (!payload || payload.k === "preview") return refuse(410, "This download link expired or is not valid. Ask the AI app for a new one.");

  const auth = await authenticateAiConnection(payload.c);
  if (!auth.ok) {
    // Paused (AI apps off): try again later. Anything else: this link cannot be used.
    return auth.retryAfter != null ? refuse(503, auth.message, { "Retry-After": String(auth.retryAfter) }) : refuse(403, auth.message);
  }
  const principal = auth.principal;
  if (!hasLevel(principal.levels, "read") || !canDownload(principal.role)) {
    return refuse(403, "This account cannot download files.");
  }
  const switches = await getToolSwitches(principal.role, principal.connectionId);
  const tool = TICKET_TOOL[payload.k];
  if (switches.roleOff.includes(tool) || switches.connectionOff.includes(tool)) {
    return refuse(403, "The tool that made this link is turned off for this AI connection now.");
  }

  if (payload.k === "core") {
    if (!coreAssetsEnabled(await getFeatureFlags())) return refuse(403, CORE_TURNED_OFF);
    const variant = parseDownloadVariant(payload.var);
    const size = parseDownloadSize(payload.size);
    const format = parseDownloadFormat(payload.fmt);
    if (!variant || !size || !format) return refuse(400, "This download link is not valid.");
    try {
      const file = await buildCoreDownload(payload.a, variant, size, format, principal.role);
      logAudit({
        actorUserId: principal.userId,
        actorEmail: principal.email,
        actorKind: "ai",
        aiConnectionId: principal.connectionId,
        action: "core.download",
        entityType: "core_kit",
        entityId: payload.a,
        summary: `Downloaded a Branding kit (link from AI app “${principal.name.slice(0, 60)}”)`,
      });
      return new NextResponse(new Uint8Array(file.body), {
        headers: {
          "Content-Type": file.contentType,
          "Content-Disposition": `attachment; filename="${asciiFilename(file.filename)}"`,
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch (error) {
      if (error instanceof DownloadError) {
        logAiToolCall({ principal, tool: "get_core_download", outcome: "refused", reason: error.message, args: { kit_id: payload.a } });
        return refuse(error.status, error.message);
      }
      throw error;
    }
  }

  if (payload.k === "analytics") {
    // Same checks as GET /api/analytics/export, for the person behind the connection, now.
    if (!hasLevel(principal.levels, "admin") || !hasRole(principal.role, "admin")) {
      return refuse(403, "Only admins whose AI app has Admin access can open Analytics exports.");
    }
    if (!analyticsEnabled(await getFeatureFlags())) return refuse(403, "Analytics is turned off.");
    const exported = await exportAnalyticsCsv({
      report: payload.a,
      range: payload.range,
      inactive: payload.inactive ?? null,
      stale: payload.stale ?? null,
    });
    if ("unavailable" in exported) return refuse(503, "Analytics is not in the database yet.");
    if ("error" in exported) return refuse(exported.status, exported.error);
    logAiToolCall({ principal, tool: "export_analytics", outcome: "ok", reason: "Opened the export link", args: { report: payload.a, range: payload.range } });
    return new NextResponse(exported.body, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${asciiFilename(exported.filename)}"`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const result = await resolveStaffDownload(principal, {
    assetId: payload.a,
    preset: payload.p ?? null,
    sizeId: payload.s ?? null,
    custom:
      payload.w || payload.h || payload.fit || payload.fmt
        ? { w: payload.w ?? null, h: payload.h ?? null, fit: payload.fit ?? null, fmt: payload.fmt ?? null }
        : null,
    crop: payload.crop ?? null,
  });
  if (!result.ok) {
    logAiToolCall({ principal, tool: "get_download_link", outcome: "refused", reason: result.error, args: { asset_id: payload.a }, assetId: payload.a });
    return refuse(result.status, result.error);
  }
  const log = result.log;
  if (log) {
    const userEmail = principal.email;
    after(() => {
      void logDownloadEvent({ ...log, userEmail }).catch(() => undefined);
    });
  }
  const response = NextResponse.redirect(new URL(result.url, request.url), 302);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
