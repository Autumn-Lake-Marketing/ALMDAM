/**
 * One-shot: set Corporate kit cover_asset_id to the preferred asset
 * (two-color SVG → SVG → two-color/Black raster).
 *
 * Requires set_updated_at to nest the assets view_count check
 * (supabase/migrations/20260915000002_set_updated_at_non_assets.sql).
 *
 *   npm run backfill:covers -- --dry-run
 *   npm run backfill:covers -- --apply
 */
import { loadEnvConfig } from "@next/env";
import { pickCoverAssetId } from "../lib/core-cover";

const USAGE = `Usage: npm run backfill:covers -- [--dry-run|--apply]

Updates cover_asset_id on kits named Corporate · * using the cover preference.
--dry-run is the default.`;

async function main() {
  const apply = process.argv.includes("--apply");
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  loadEnvConfig(process.cwd());
  const { db } = await import("../lib/db");
  const { rows: kits } = await db().query<{ id: string; name: string; cover_asset_id: string | null }>(
    `select id::text as id, name, cover_asset_id::text as cover_asset_id
       from asset_library.core_kits
      where name ilike 'Corporate · %'
      order by name`,
  );
  let changed = 0;
  for (const kit of kits) {
    const { rows: variants } = await db().query<{
      id: string;
      filename: string;
      mime_type: string;
      label: string;
    }>(
      `select a.id::text as id, a.filename, a.mime_type, v.label
         from asset_library.core_kit_variants v
         join asset_library.assets a on a.id = v.asset_id
        where v.kit_id = $1`,
      [kit.id],
    );
    const next = pickCoverAssetId(variants);
    const current = variants.find((v) => v.id === kit.cover_asset_id);
    const preferred = variants.find((v) => v.id === next);
    const line = `${kit.name}: ${current ? `${current.filename} (${current.label})` : "(none)"} → ${
      preferred ? `${preferred.filename} (${preferred.label})` : "(none)"
    }`;
    if (!next || next === kit.cover_asset_id) {
      console.log(`  keep  ${line}`);
      continue;
    }
    changed += 1;
    console.log(`  ${apply ? "update" : "would"}  ${line}`);
    if (apply) {
      await db().query(`update asset_library.core_kits set cover_asset_id = $2::uuid where id = $1`, [
        kit.id,
        next,
      ]);
    }
  }
  console.log(`\n${apply ? "Updated" : "Would update"} ${changed} of ${kits.length} Corporate kits.`);
  if (!apply && changed > 0) console.log("Re-run with --apply to write.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
