import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { listDownloadPresets } from "@/lib/download-presets-db";
import { downloadPresetsAdminEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { DownloadPresetsPanel } from "../DownloadPresetsPanel";
import { SectionSettings } from "../section-settings";
import { RegionsPanel } from "../RegionsPanel";
import { listRegionsState } from "@/lib/regions";

export const metadata = { title: "Settings – Library" };

export default async function LibrarySettingsPage() {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  const presetsOn = downloadPresetsAdminEnabled(flags);
  const [presets, regions] = await Promise.all([
    presetsOn ? listDownloadPresets() : Promise.resolve([]),
    listRegionsState(),
  ]);
  return (
    <div className="space-y-6">
      <SectionSettings
        section="library"
        flags={flags}
        slots={{
          ...(presetsOn ? { "download-presets": <DownloadPresetsPanel presets={presets} /> } : {}),
          regions: <RegionsPanel regions={regions.regions} ready={regions.ready} />,
        }}
      />
    </div>
  );
}
