import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { bulkEnrichAssets } from "@/lib/assets";
import { getFeatureFlag } from "@/lib/feature-flags";

export const runtime = "nodejs";

/** Review's "Bulk labels": the Review queue and Edit tags (Approvers and Admins by default, or access grants). */
export async function POST(request: Request) {
  const auth = await requireCapability(["review_queue", "edit_tags"]);
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("bulk_actions_enabled"))) {
    return NextResponse.json({ error: "Bulk actions are turned off." }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { ids, facility_ids, tags } = body as {
    ids?: unknown;
    facility_ids?: unknown;
    tags?: string[];
  };

  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string" || !id)) {
    return NextResponse.json({ error: "ids must be a non-empty string array" }, { status: 400 });
  }

  const hasFacility = Object.prototype.hasOwnProperty.call(body, "facility_ids");
  const hasTags = Object.prototype.hasOwnProperty.call(body, "tags");
  if (!hasFacility && !hasTags) {
    return NextResponse.json({ error: "Provide facility_ids and/or tags" }, { status: 400 });
  }

  if (hasFacility && !Array.isArray(facility_ids)) {
    return NextResponse.json({ error: "facility_ids must be an array" }, { status: 400 });
  }
  const facilityIds = hasFacility
    ? (facility_ids as unknown[]).map((id) => String(id).trim()).filter((id) => id && id !== "null")
    : undefined;
  const parsedTags = hasTags
    ? Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : []
    : undefined;

  await bulkEnrichAssets(ids as string[], {
    facilityIds,
    tags: parsedTags,
    actorEmail: auth.email,
    actorUserId: auth.id,
  });
  return NextResponse.json({ ok: true });
}
