import { requireCapability } from "@/lib/auth";
import { listFacilities } from "@/lib/assets";
import { CoreUploadForm } from "@/app/components/CoreUploadForm";
import { CoreSwatchStrip } from "@/app/components/ui/CoreSwatchStrip";
import { PageHeader } from "@/app/components/ui/PageHeader";

export const metadata = { title: "Upload branding asset" };

export default async function NewCoreKitPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await requireCapability("upload", { role: "contributor" });
  if (user instanceof Response) return null;
  const [{ error }, facilities] = await Promise.all([searchParams, listFacilities()]);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        back={{ href: "/branding", label: "All branding" }}
        title="Upload branding asset"
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <CoreSwatchStrip />
            One kit, multiple variant files (logo, wordmark, black/white). Download uses the builder — not a blind original.
          </span>
        }
      />
      <CoreUploadForm me={{ id: user.id, email: user.email, displayName: user.displayName ?? null }} facilities={facilities} error={typeof error === "string" ? error : undefined} />
    </div>
  );
}
