import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { lookupImageSizes } from "@/lib/cloudinary-dimensions";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const maxDuration = 60;

const BATCH = 25;

type MissingRow = { id: string; cloudinary_public_id: string };

export async function POST(request: Request) {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;

  let skip: string[] = [];
  try {
    const body = (await request.json()) as { skip?: unknown };
    if (Array.isArray(body.skip)) {
      skip = body.skip.filter((id): id is string => typeof id === "string" && isUuid(id)).slice(0, 500);
    }
  } catch {
    skip = [];
  }

  const pool = db();
  let rows: MissingRow[];
  let remaining = 0;
  try {
    const selected = await pool.query<MissingRow>(
      `select a.id::text as id, a.cloudinary_public_id
         from asset_library.assets a
        where (to_jsonb(a)->>'width') is null
          and a.mime_type not like 'video/%'
          and not (a.id = any($1::uuid[]))
        order by a.created_at
        limit ${BATCH}`,
      [skip],
    );
    rows = selected.rows;
    const count = await pool.query<{ n: string }>(
      `select count(*)::text as n
         from asset_library.assets a
        where (to_jsonb(a)->>'width') is null
          and a.mime_type not like 'video/%'
          and not (a.id = any($1::uuid[]))`,
      [skip],
    );
    remaining = Number(count.rows[0]?.n ?? 0);
  } catch (error) {
    console.error("[asset-dimensions]", error instanceof Error ? error.message : "could not list files");
    return NextResponse.json({ error: "Could not list files that are missing a size." }, { status: 500 });
  }

  if (rows.length === 0) {
    return NextResponse.json({ updated: 0, remaining: 0, skipped: [] });
  }

  const looked = await lookupImageSizes(rows.map((row) => ({ id: row.id, publicId: row.cloudinary_public_id })));
  if (!looked.ok) {
    return NextResponse.json({ error: "Could not read image sizes from the originals in R2." }, { status: 502 });
  }

  let updated = 0;
  const skipped: string[] = [];
  for (const row of rows) {
    const found = looked.byId.get(row.id);
    if (!found) {
      skipped.push(row.id);
      continue;
    }
    try {
      if (found.hasAlpha == null) {
        await pool.query(`update asset_library.assets set width = $2, height = $3 where id = $1::uuid`, [
          row.id,
          found.width,
          found.height,
        ]);
      } else {
        await pool.query(
          `update asset_library.assets set width = $2, height = $3, has_alpha = $4 where id = $1::uuid`,
          [row.id, found.width, found.height, found.hasAlpha],
        );
      }
      updated += 1;
    } catch (error) {
      console.error("[asset-dimensions]", row.id, error instanceof Error ? error.message : "update failed");
      skipped.push(row.id);
    }
  }

  return NextResponse.json({
    updated,
    remaining: Math.max(0, remaining - updated),
    skipped,
  });
}
