import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { can } from "@/lib/access-grant-rules";
import { hasRole } from "@/lib/auth-rules";
import { suggestCreators } from "@/lib/creators";

export const runtime = "nodejs";

/**
 * "Who made this?" suggestions while typing: ALMDAM users by display name or email, then names
 * typed before. For people who can upload (Upload and Branding upload), and for people who can
 * change Creators after upload: Approvers, Admins, and someone asked to review a file.
 */
export async function GET(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const editsCreators = hasRole(auth.role, "approver") || (auth.role !== "guest" && auth.reviewFiles.length > 0);
  if (!can(auth, "upload") && !editsCreators) {
    return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  }
  const q = new URL(request.url).searchParams.get("q") ?? "";
  return NextResponse.json({ suggestions: await suggestCreators(q) }, { headers: { "Cache-Control": "no-store" } });
}
