import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { getFeatureFlags } from "@/lib/feature-flags";
import { SectionSettings } from "../section-settings";

export const metadata = { title: "Settings – Notifications" };

export default async function NotificationsSettingsPage() {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  return (
    <div className="space-y-6">
      <SectionSettings section="notifications" flags={flags} />
    </div>
  );
}
