/**
 * Rows for database tests. Test-only. Each helper takes any pg client (superuser for legacy rows
 * that predate a migration, or the app role to prove the app's own grants are enough).
 */

import { randomUUID } from "node:crypto";
import type { ClientBase, Pool } from "pg";

type Queryable = Pick<ClientBase | Pool, "query">;

export type SeedUser = { id: string; email: string; role: "guest" | "viewer" | "contributor" | "approver" | "admin" };

export async function seedUser(db: Queryable, email: string, role: SeedUser["role"]): Promise<SeedUser> {
  const id = randomUUID();
  await db.query(
    `insert into asset_library.app_users (id, email, role, active) values ($1, $2, $3::asset_library.app_user_role, true)`,
    [id, email.toLowerCase(), role],
  );
  return { id, email: email.toLowerCase(), role };
}

export async function seedUploadLink(db: Queryable, name: string): Promise<string> {
  const id = randomUUID();
  await db.query(`insert into asset_library.upload_links (id, token, name) values ($1, $2, $3)`, [id, randomUUID(), name]);
  return id;
}

export type SeedAssetInput = {
  id?: string;
  filename?: string;
  mimeType?: string;
  uploadedBy?: string | null;
  status?: string;
  source?: string;
  uploadLinkId?: string | null;
  contentSha256?: string;
};

export async function seedAsset(db: Queryable, input: SeedAssetInput = {}): Promise<string> {
  const id = input.id ?? randomUUID();
  await db.query(
    `insert into asset_library.assets
       (id, cloudinary_public_id, cloudinary_url, filename, mime_type, file_size_bytes, status, source,
        uploaded_by, upload_link_id, content_sha256)
     values ($1, $2, $3, $4, $5, 1234, $6::asset_library.asset_status, $7::asset_library.asset_source, $8, $9, $10)`,
    [
      id,
      `asset-library/unassigned/${id}`,
      `https://res.cloudinary.com/demo/image/upload/asset-library/unassigned/${id}.jpg`,
      input.filename ?? `${id.slice(0, 8)}.jpg`,
      input.mimeType ?? "image/jpeg",
      input.status ?? "approved",
      input.source ?? "manual",
      input.uploadedBy ?? null,
      input.uploadLinkId ?? null,
      input.contentSha256 ?? id.replace(/-/g, "").padEnd(64, "0"),
    ],
  );
  return id;
}

export async function seedKit(db: Queryable, name: string): Promise<string> {
  const id = randomUUID();
  await db.query(`insert into asset_library.core_kits (id, name) values ($1, $2)`, [id, name]);
  return id;
}

export async function seedKitFile(
  db: Queryable,
  input: { kitId: string; assetId: string; label: string; position: number; layout: string | null },
): Promise<void> {
  await db.query(
    `insert into asset_library.core_kit_variants (kit_id, asset_id, label, position, layout) values ($1, $2, $3, $4, $5)`,
    [input.kitId, input.assetId, input.label, input.position, input.layout],
  );
}

export async function seedTags(db: Queryable, assetId: string, tags: readonly string[]): Promise<void> {
  for (const tag of tags) {
    const { rows } = await db.query<{ id: string }>(
      `insert into asset_library.descriptive_tags (name) values ($1)
       on conflict ((lower(name))) do update set name = asset_library.descriptive_tags.name
       returning id`,
      [tag],
    );
    await db.query(
      `insert into asset_library.asset_descriptive_tags (asset_id, descriptive_tag_id) values ($1, $2) on conflict do nothing`,
      [assetId, rows[0].id],
    );
  }
}

export async function seedAnalysis(
  db: Queryable,
  input: { assetId: string; description: string; keywords?: string[]; model?: string },
): Promise<void> {
  await db.query(
    `insert into asset_library.asset_ai_analysis (asset_id, status, model, description, keywords, visible_text, analyzed_at)
     values ($1, 'done', $2, $3, $4::text[], '', now())
     on conflict (asset_id) do update set description = excluded.description, keywords = excluded.keywords, status = 'done'`,
    [input.assetId, input.model ?? "anthropic/claude-haiku-5.5", input.description, input.keywords ?? []],
  );
}

export async function seedAiTag(db: Queryable, assetId: string, name: string, confidence = 0.95): Promise<void> {
  const { rows } = await db.query<{ id: string }>(
    `insert into asset_library.ai_tags (name) values ($1)
     on conflict ((lower(name))) do update set name = asset_library.ai_tags.name
     returning id`,
    [name],
  );
  await db.query(
    `insert into asset_library.asset_ai_tags (asset_id, ai_tag_id, confidence) values ($1, $2, $3) on conflict do nothing`,
    [assetId, rows[0].id, confidence],
  );
}

export async function setSetting(db: Queryable, key: string, value: unknown): Promise<void> {
  await db.query(
    `insert into asset_library.app_settings (key, value) values ($1, $2::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [key, JSON.stringify(value)],
  );
}
