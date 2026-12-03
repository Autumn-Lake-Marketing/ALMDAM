import Link from "next/link";
import { connection } from "next/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { DeliveredFiles, RestrictionLifted } from "@/app/components/requests/DeliveredFiles";
import { RequestActions } from "@/app/components/requests/RequestActions";
import { RequestStatusChip } from "@/app/components/requests/RequestStatusChip";
import { PageHeader } from "@/app/components/ui/PageHeader";
import {
  CONSENT_CHECK_COPY,
  INTENDED_USE_LABELS,
  accessRestrictionLifted,
  consentBanner,
  deliverableKindLabels,
  isIntendedUse,
  requestDeliveryLabel,
  requestDueLabel,
  requesterLabel,
  residentLabel,
  shortRequestDay,
  utcDay,
} from "@/lib/asset-request-rules";
import { getStaffRequest, listAssignableUsers, requestTargetStatus } from "@/lib/asset-requests";
import { requireCapability } from "@/lib/auth";
import { listCollectionOptions } from "@/lib/collections";
import {
  getFeatureFlags,
  photoReleasesEnabled,
  shareLinkLoginEnabled,
  shareLinkPasswordEnabled,
  shareLinksEnabled,
} from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";
import { GuestAccessReview } from "@/app/components/requests/GuestAccessReview";
import { guestAccessFileViews } from "@/lib/guest-access-views";

export const metadata = { title: "Request" };

export default async function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const user = await requireCapability("requests");
  if (user instanceof Response) return null;
  const { id } = await params;
  const flags = await getFeatureFlags();
  let row: Awaited<ReturnType<typeof getStaffRequest>> = null;
  let collections: { id: string; name: string }[] = [];
  let assignees: { email: string }[] = [];
  try {
    [row, collections, assignees] = await Promise.all([
      getStaffRequest(id),
      // Delivering an existing collection makes a share link on it: only collections this person
      // may make links on (lib/collection-access-rules.ts; the fulfil route checks it too).
      listCollectionOptions(user, "share"),
      listAssignableUsers(),
    ]);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  if (!row) notFound();
  // A guest's access request is answered file by file (batch 10-28, item 3).
  const guestFiles = row.request_type === "guest_access" ? await guestAccessFileViews(row, user) : null;
  const targetStatus =
    row.request_type === "access" && row.status === "fulfilled" && !row.fulfilled_share_token
      ? await requestTargetStatus(row.target_asset_id)
      : null;
  const lifted = accessRestrictionLifted({
    requestType: row.request_type,
    status: row.status,
    shareToken: row.fulfilled_share_token,
    assetStatus: targetStatus,
  });
  const headerStore = await headers();
  const host = headerStore.get("x-forwarded-host") ?? headerStore.get("host") ?? "";
  const proto = headerStore.get("x-forwarded-proto") ?? "https";
  const share =
    row.status === "fulfilled" && row.fulfilled_share_token ? `${proto}://${host}/s/${row.fulfilled_share_token}` : null;
  const uses = row.intended_uses.filter(isIntendedUse).map((use) => INTENDED_USE_LABELS[use]);
  const kinds = deliverableKindLabels(row.deliverable_kinds);
  const closed = row.status === "fulfilled" || row.status === "declined";
  const today = utcDay();
  const delivery = requestDeliveryLabel({
    status: row.status,
    shareToken: row.fulfilled_share_token,
    shareActive: row.fulfilled_share_active,
  });
  const due = requestDueLabel(row.due_on, row.status, today);
  const who = requesterLabel(row);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader
        back={{ href: "/requests", label: "Requests" }}
        title={row.title}
        subtitle={row.request_type === "access" ? "Access request" : row.request_type === "guest_access" ? "Guest access request" : "Asset request"}
        actions={
          closed || guestFiles ? null : (
            <a href="#fulfil" className="btn btn-primary">
              Fulfil request
            </a>
          )
        }
      />
      {guestFiles ? (
        <GuestAccessReview requestId={row.id} guest={who} files={guestFiles} editable />
      ) : null}
      {consentBanner({
        releasesOn: photoReleasesEnabled(flags),
        residents: row.identifiable_residents,
        status: row.status,
      }) ? (
        <p className="alert alert-warning">{CONSENT_CHECK_COPY}</p>
      ) : null}
      <section className="card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-5">
          <div className="min-w-0">
            <p className="text-sm font-bold text-ink">{who}</p>
            <p className="mt-1 text-sm text-ink-muted">
              Asked {shortRequestDay(row.created_at.slice(0, 10), today)}
              {" · "}
              {row.facility_name ?? "Any facility"}
            </p>
          </div>
          <RequestStatusChip status={row.status} label={delivery.label} />
        </div>
        <dl className="grid gap-4 px-4 py-4 sm:grid-cols-2 sm:px-5">
          <div>
            <dt className="text-xs font-medium text-ink-faint">Type</dt>
            <dd className="mt-1 text-sm text-ink">
              {kinds.length === 0
                ? "Not set"
                : kinds.map((label) => (
                    <span key={label} className="badge mr-1">
                      {label}
                    </span>
                  ))}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-ink-faint">Due</dt>
            <dd className="mt-1 text-sm text-ink">{due ?? "No due date"}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-ink-faint">Residents</dt>
            <dd className="mt-1 text-sm text-ink">{residentLabel(row.identifiable_residents)}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-ink-faint">Intended use</dt>
            <dd className="mt-1 text-sm text-ink">{uses.length > 0 ? uses.join(", ") : "Not set"}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-ink-faint">Source</dt>
            <dd className="mt-1 text-sm text-ink">
              {row.source === "public_link" ? `Request link: ${row.request_link_name ?? "request link"}` : "Staff"}
            </dd>
          </div>
          {row.has_example ? (
            <div>
              <dt className="text-xs font-medium text-ink-faint">Example</dt>
              <dd className="mt-1">
                <a href={`/api/requests/${row.id}/example`} className="btn btn-ghost btn-sm">
                  {row.example_filename || "Open example"}
                </a>
              </dd>
            </div>
          ) : null}
          {row.target_asset_id ? (
            <div>
              <dt className="text-xs font-medium text-ink-faint">File</dt>
              <dd className="mt-1">
                <Link href={`/assets/${row.target_asset_id}`} className="btn btn-secondary btn-sm">
                  Open the file
                </Link>
              </dd>
            </div>
          ) : null}
          {row.details ? (
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-ink-faint">What they asked for</dt>
              <dd className="mt-1 whitespace-pre-wrap text-sm text-ink">{row.details}</dd>
            </div>
          ) : null}
          {row.decline_reason ? (
            <div className="sm:col-span-2">
              <dt className="text-xs font-medium text-ink-faint">Decline reason</dt>
              <dd className="mt-1 whitespace-pre-wrap text-sm text-ink">{row.decline_reason}</dd>
            </div>
          ) : null}
        </dl>
      </section>
      {share ? (
        <DeliveredFiles
          shareUrl={share}
          collectionId={row.fulfilled_collection_id}
          linkId={row.fulfilled_share_link_id}
          active={row.fulfilled_share_active !== false}
          canRevoke
          description={
            row.request_type === "access"
              ? "This private link opens the file. Copy it or turn it off."
              : undefined
          }
        />
      ) : null}
      {lifted ? <RestrictionLifted /> : null}
      {row.request_type === "guest_access" ? null : (
      <RequestActions
        requestId={row.id}
        status={row.status}
        assignee={row.assignee_email}
        assignees={assignees}
        due={row.due_on}
        notes={row.internal_notes}
        closed={closed}
        requestType={row.request_type}
        collections={collections}
        passwordEnabled={shareLinkPasswordEnabled(flags)}
        loginEnabled={shareLinkLoginEnabled(flags)}
        shareLinksOn={shareLinksEnabled(flags)}
        requesterEmail={row.requester_user_id ? row.requester_email : null}
      />
      )}
    </div>
  );
}
