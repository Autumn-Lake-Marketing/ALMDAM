import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { SettingsIndexRedirect } from "./settings-index-redirect";

export default async function SettingsIndex({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (typeof value === "string") params.set(key, value);
    else if (Array.isArray(value) && value[0]) params.set(key, value[0]);
  }
  const qs = params.toString();
  return <SettingsIndexRedirect fallback={`/settings/general${qs ? `?${qs}` : ""}`} />;
}
