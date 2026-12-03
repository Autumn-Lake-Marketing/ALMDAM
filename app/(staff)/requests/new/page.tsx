import { connection } from "next/server";
import { notFound } from "next/navigation";
import { AccessRequestForm } from "@/app/components/requests/AccessRequestForm";
import { AssetRequestForm } from "@/app/components/requests/AssetRequestForm";
import { PageHeader } from "@/app/components/ui/PageHeader";
import {
  ACCESS_REQUESTS_OFF,
  assetNeedsAccessRequest,
  assetVisibleForAccessRequest,
  requestIdShape,
} from "@/lib/asset-request-rules";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { getAsset, listFacilities } from "@/lib/assets";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { accessRequestsEnabled, getFeatureFlags, photoReleasesEnabled } from "@/lib/feature-flags";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";

export const metadata = { title: "Request an asset" };

export default async function NewRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ asset?: string | string[]; title?: string | string[] }>;
}) {
  await connection();
  const user = await requireRole("viewer");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const assetId = Array.isArray(sp.asset) ? sp.asset[0] : sp.asset;
  const titleRaw = Array.isArray(sp.title) ? sp.title[0] : sp.title;
  const initialTitle = (titleRaw ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (assetId) {
    const flags = await getFeatureFlags();
    if (!accessRequestsEnabled(flags)) {
      return (
        <div>
          <PageHeader back={{ href: "/", label: "Library" }} title="Request access" />
          <p className="text-sm text-ink-muted">{ACCESS_REQUESTS_OFF}</p>
        </div>
      );
    }
    if (!requestIdShape(assetId)) notFound();
    await Promise.all([
      enforceAssetExpiry({ assetIds: [assetId] }),
      enforceReleaseRestrictions({ assetIds: [assetId] }),
    ]);
    const asset = await getAsset(assetId);
    if (!asset || !assetVisibleForAccessRequest(asset.status, hasRole(user.role, "approver"))) notFound();
    if (!assetNeedsAccessRequest(asset)) {
      return (
        <div>
          <PageHeader back={{ href: `/assets/${asset.id}`, label: "Asset" }} title="Request access" />
          <p className="text-sm text-ink-muted">Request access is for a restricted or expired asset.</p>
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-xl">
        <PageHeader
          back={{ href: `/assets/${asset.id}`, label: "Asset" }}
          title="Request access"
          subtitle={asset.filename}
        />
        <AccessRequestForm assetId={asset.id} />
      </div>
    );
  }
  const [facilities, flags] = await Promise.all([listFacilities(), getFeatureFlags()]);
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader
        back={{ href: "/requests/mine", label: "My requests" }}
        title="Request an asset"
        subtitle="Marketing will attach files or a collection when it's ready."
      />
      <AssetRequestForm
        mode="staff"
        facilities={facilities}
        initialTitle={initialTitle}
        releasesOn={photoReleasesEnabled(flags)}
      />
    </div>
  );
}
