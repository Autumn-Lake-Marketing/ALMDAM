import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { getFeatureFlags, isMissingAppSettings } from "@/lib/feature-flags";
import { SETTINGS } from "@/lib/settings-registry";
import { AllFeatures, type FlagMeta } from "../all-features";
import { SectionSettings } from "../section-settings";

async function loadFlagMeta(keys: string[]): Promise<Map<string, FlagMeta>> {
  try {
    const { rows } = await db().query<FlagMeta & { key: string }>(
      `select key, updated_at::text as updated_at, updated_by_email
         from asset_library.app_settings
        where key = any($1::text[])`,
      [keys],
    );
    return new Map(rows.map((row) => [row.key, { updated_at: row.updated_at, updated_by_email: row.updated_by_email }]));
  } catch (error) {
    if (isMissingAppSettings(error)) return new Map();
    throw error;
  }
}

export const metadata = { title: "Settings – General" };

export default async function GeneralSettingsPage() {
  await connection();
  const modules = SETTINGS.filter((entry) => entry.module && entry.kind === "flag").map((entry) => entry.id);
  const [user, flags, meta] = await Promise.all([requireRole("admin"), getFeatureFlags(), loadFlagMeta(modules)]);
  if (user instanceof Response) return null;
  return (
    <div className="space-y-6">
      <SectionSettings section="general" flags={flags} intro={<AllFeatures flags={flags} meta={meta} />} />
    </div>
  );
}
