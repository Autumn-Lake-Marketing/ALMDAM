import { connection } from "next/server";
import Link from "next/link";
import { requireCapability } from "@/lib/auth";
import { early } from "@/lib/early";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { ASSET_SOURCES, type AssetSource } from "@/lib/assets";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { QuietRefresh } from "@/app/components/ui/QuietRefresh";
import { ReviewClient } from "@/app/components/ReviewClient";
import { loadReviewIntake } from "@/lib/review-intake";
import { countOpenPhiQueue, listOpenPhiQueuePage } from "@/lib/phi-reviews";
import { SCREEN_BATCH_SIZE } from "@/lib/screen-batches-rules";
import { serverNow } from "@/lib/server-time";
import { PhiReviewQueue } from "@/app/components/PhiReviewQueue";
import { pictureRole } from "@/lib/access-grant-rules";
import { hasRole } from "@/lib/auth-rules";
import { reviewStamp } from "@/lib/review-stamp";
import { reviewAsksForAssets } from "@/lib/review-requests";

export const metadata = { title: "Review" };

export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const sp = await searchParams;
  const source = ASSET_SOURCES.find((item) => item === sp.source) as AssetSource | undefined;
  // The queue loads with the sign-in check and is read only after requireRole passes (lib/early.ts).
  // The PHI tab loads a screen at a time; the count is read on its own (no names or text).
  const phiPromise = sp.tab === "phi" ? early(listOpenPhiQueuePage({ offset: 0, limit: SCREEN_BATCH_SIZE })) : null;
  const phiCountPromise = sp.tab === "phi" ? early(countOpenPhiQueue()) : null;
  const intakePromise = early(loadReviewIntake(source));
  const stampPromise = early(reviewStamp());
  const user = await requireCapability("review_queue");
  if (user instanceof Response) return null;
  const [intake, stamp] = await Promise.all([intakePromise, stampPromise]);
  const tab = sp.tab === "phi" && intake.ocrOn ? "phi" : "intake";
  const [phiPage, phiCount] = await Promise.all([
    intake.ocrOn && phiPromise ? phiPromise : Promise.resolve({ rows: [], consumed: 0, hasMore: false }),
    intake.ocrOn && phiCountPromise ? phiCountPromise : Promise.resolve(0),
  ]);
  const groupMode = sp.group === "person" ? "person" : "upload";
  const [media, asks] = await Promise.all([
    mediaDelivery({ assetIds: tab === "phi" ? [] : mediaIdsOf(intake.assets) }),
    // Who was asked to review files in each upload, and whether they answered (Oct 27, 2026, item 4).
    tab === "phi" ? Promise.resolve({}) : reviewAsksForAssets(intake.assets.map((asset) => asset.id), user),
  ]);

  return (
    <>
      <QuietRefresh renderedAt={serverNow()} />
      {/* Atrium page head: a big title and its count, the queue tabs on the right. */}
      <PageHeader
        back={{ href: "/", label: "Library" }}
        title={
          <>
            Needs Review
            <span className="badge ml-2.5 align-middle text-sm tabular-nums">
              {tab === "phi" ? phiCount : intake.assets.length}
            </span>
          </>
        }
        subtitle={
          intake.checklistOn
            ? "Open an upload to approve, restrict, or send files back. Approve opens once the privacy checklist is complete."
            : "Open an upload to approve, restrict, or send files back."
        }
        actions={
          intake.ocrOn ? (
            <nav aria-label="Review sections" className="underline-tabs">
              <Link href="/review" aria-current={tab === "intake" ? "page" : undefined}>
                Intake
              </Link>
              <Link href="/review?tab=phi" aria-current={tab === "phi" ? "page" : undefined}>
                PHI flags
              </Link>
            </nav>
          ) : null
        }
      />
      <form method="get" className="filter-line mb-5 items-center">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-ink-faint">Source</span>
          <select name="source" defaultValue={source ?? ""} className="field">
            <option value="">All sources</option>
            {ASSET_SOURCES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        {groupMode === "person" ? <input type="hidden" name="group" value="person" /> : null}
        <button type="submit" className="btn btn-secondary btn-sm">
          Apply
        </button>
      </form>
      {tab === "phi" ? (
        <PhiReviewQueue
          hasMore={phiPage.hasMore}
          consumed={phiPage.consumed}
          rows={phiPage.rows.map((row) => ({
            id: row.id,
            filename: row.filename,
            status: row.status,
            categories: row.categories,
            reasons: row.reasons,
          }))}
        />
      ) : (
        <ReviewClient
          view="list"
          assets={intake.assets.map((asset) => presentForClient(pictureRole(user), asset, media))}
          facilities={intake.facilities}
          kits={intake.kits}
          memberships={intake.memberships}
          releasesByAsset={intake.releasesByAsset}
          privacyByAsset={intake.privacyByAsset}
          releaseOptions={hasRole(user.role, "approver") ? intake.releaseOptions : []}
          today={intake.today}
          releasesEnabled={intake.releasesOn}
          checklistRequired={intake.checklistOn}
          coreEnabled={intake.coreOn}
          bulkEnabled={intake.bulkOn}
          rejectedAutoDelete={intake.rejectedAutoDelete}
          phiByAsset={intake.phiByAsset}
          ocrEnabled={intake.ocrOn}
          groupMode={groupMode}
          source={source ?? null}
          stamp={stamp.stamp}
          stampLatest={stamp.latest}
          asksByAsset={asks}
        />
      )}
    </>
  );
}
