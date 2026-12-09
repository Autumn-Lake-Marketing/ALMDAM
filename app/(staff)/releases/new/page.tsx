import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { getAsset, isUuid, listFacilities } from "@/lib/assets";
import { utcToday } from "@/lib/photo-release-rules";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { ReleaseForm } from "@/app/components/releases/ReleaseForm";

export const metadata = { title: "New photo release" };

export default async function NewReleasePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("approver");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const assetParam = typeof sp.asset === "string" && isUuid(sp.asset) ? sp.asset : null;
  const [facilities, asset] = await Promise.all([
    listFacilities(),
    assetParam ? getAsset(assetParam) : Promise.resolve(null),
  ]);
  const returnTo = asset ? (sp.return === "review" ? "/review" : `/assets/${asset.id}`) : null;

  return (
    <>
      <PageHeader
        back={asset ? { href: returnTo ?? "/releases", label: "Back" } : { href: "/releases", label: "Photo releases" }}
        title="New photo release"
        subtitle={
          asset ? (
            <>
              Will be linked to <span className="font-medium text-ink">{asset.filename}</span> when saved.
            </>
          ) : (
            "Record who signed, what they agreed to, and when it expires."
          )
        }
      />
      <ReleaseForm facilities={facilities} today={utcToday()} linkAssetId={asset?.id ?? null} returnTo={returnTo} />
    </>
  );
}
