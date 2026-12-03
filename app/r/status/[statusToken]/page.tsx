import { connection } from "next/server";
import { CopyTextButton } from "@/app/components/requests/CopyTextButton";
import { PublicMessage, PublicShell } from "@/app/components/ui/PublicShell";
import { REQUESTS_OFF, requestDeliveryLabel, toPublicRequestStatus } from "@/lib/asset-request-rules";
import { getPublicRequestStatus } from "@/lib/asset-requests";
import { assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { headers } from "next/headers";
import { isMissingRelation } from "@/lib/pg-errors";

export const metadata = { title: "Request status", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function RequestStatusPage({ params }: { params: Promise<{ statusToken: string }> }) {
  await connection();
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) return <PublicMessage>{REQUESTS_OFF}</PublicMessage>;
  const { statusToken } = await params;
  let row: Awaited<ReturnType<typeof getPublicRequestStatus>> = null;
  try {
    row = await getPublicRequestStatus(statusToken);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  const view = row ? toPublicRequestStatus(row) : null;
  if (!view) return <PublicMessage>This status link is not available.</PublicMessage>;
  const headerStore = await headers();
  const host = headerStore.get("x-forwarded-host") ?? headerStore.get("host") ?? "";
  const proto = headerStore.get("x-forwarded-proto") ?? "https";
  const share = view.share_url && host ? `${proto}://${host}${view.share_url}` : null;

  return (
    <PublicShell width="max-w-lg">
      <div className="card card-section space-y-4">
        <h1 className="page-title">{view.title}</h1>
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-sm">
          <dt className="text-ink-muted">Status</dt>
          <dd>{requestDeliveryLabel({ status: view.status, shareToken: row?.share_token }).label}</dd>
          <dt className="text-ink-muted">Due</dt>
          <dd>{view.due_on ?? "—"}</dd>
          {view.decline_reason ? (
            <>
              <dt className="text-ink-muted">Reason</dt>
              <dd>{view.decline_reason}</dd>
            </>
          ) : null}
        </dl>
        {view.restriction_lifted ? (
          <p className="text-sm text-ink">Restriction lifted. The file is available to everyone again.</p>
        ) : share ? (
          <div className="space-y-2">
            <p className="text-sm font-medium text-ink">Delivered files</p>
            <p className="break-all text-sm">
              <a href={share}>{share}</a>
            </p>
            <CopyTextButton text={share} label="Copy link" />
          </div>
        ) : (
          <p className="text-sm text-ink-muted">Bookmark this page to check for updates.</p>
        )}
      </div>
    </PublicShell>
  );
}
