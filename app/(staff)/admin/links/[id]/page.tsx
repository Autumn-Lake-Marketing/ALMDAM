import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { AssetImage } from "@/app/components/AssetPreview";
import { Inbox } from "lucide-react";
import { LinkForm } from "@/app/components/LinkForm";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { formatFacilities } from "@/app/components/reviewEnrichment";
import {
  listAssets,
  listDescriptiveTags,
  listFacilities,
} from "@/lib/assets";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { getUploadLink } from "@/lib/upload-links";
import { listCollectionOptions } from "@/lib/collections";
import { listRegions } from "@/lib/regions";
import { linkCollectionsFor } from "@/lib/collection-access";
import { pictureRole } from "@/lib/access-grant-rules";

export const metadata = { title: "Outside upload link" };

export default async function EditLinkPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const user = await requireRole("approver");
  if (user instanceof Response) return null;
  const { id } = await params;
  const [link, facilities, regions, existingTags, collections] = await Promise.all([
    getUploadLink(id),
    listFacilities(),
    listRegions(),
    listDescriptiveTags(),
    // Collections this person may add files to, plus the ones the link already sends files to.
    listCollectionOptions(user, "add"),
  ]);
  if (!link) notFound();
  // The link's collections this person may see stay offered; ones they cannot see are not named
  // and stay on the link when it is saved (PATCH keeps them).
  const linked = await linkCollectionsFor(user, link.collections);
  for (const kept of linked.shown) {
    if (!collections.some((option) => option.id === kept.id)) collections.push({ id: kept.id, name: kept.name });
  }
  const listed = await listAssets({ uploadLinkId: link.id });
  const media = await mediaDelivery({ assetIds: mediaIdsOf(listed) });
  const uploads = listed.map((asset) => presentForClient(pictureRole(user), asset, media));

  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: "/admin/links", label: "Outside upload links" }}
        title={link.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill status={link.active ? "approved" : "neutral"} label={link.active ? "Active" : "Paused"} />
            {link.core ? <span className="badge badge-core">Branding</span> : null}
            {link.require_creator ? <span className="badge">Requires who made this</span> : null}
            <span>
              Public URL:{" "}
              <code className="rounded border border-border bg-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
                /u/{link.token}
              </code>
            </span>
          </span>
        }
        actions={
          <a href="#edit" className="btn btn-secondary btn-sm">
            Edit link
          </a>
        }
      />

      <section className="space-y-3">
        <h2 className="section-title flex items-center gap-2">
          Uploads through this link
          <span className="badge">{uploads.length}</span>
        </h2>
        {uploads.length === 0 ? (
          <EmptyState icon={Inbox} title="No files have been uploaded through this link yet." />
        ) : (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {uploads.map((a) => (
              <li key={a.id} className="card overflow-hidden">
                <Link href={`/assets/${a.id}`} className="block">
                  <AssetImage
                    src={a.media.grid}
                    alt={a.filename}
                    className="aspect-[4/3] w-full"
                  />
                </Link>
                <div className="space-y-1.5 border-t border-border p-3">
                  <p className="truncate text-sm font-medium text-ink" title={a.filename}>
                    <Link href={`/assets/${a.id}`} className="hover:underline">
                      {a.filename}
                    </Link>
                  </p>
                  <p className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                    <span className="truncate">{formatFacilities(a.facilities)}</span>
                    <StatusPill status={a.status} />
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="mx-auto max-w-2xl scroll-mt-24 space-y-4" id="edit">
        <h2 className="section-title text-base">Edit link</h2>
        <LinkForm
          facilities={facilities}
          regions={regions}
          existingTags={existingTags}
          collections={collections}
          linkId={link.id}
          initial={{
            name: link.name,
            active: link.active,
            expires_at: link.expires_at,
            instructions: link.instructions,
            auto_tags: link.auto_tags,
            require_name: link.require_name,
            require_email: link.require_email,
            require_creator: link.require_creator,
            auto_approve: link.auto_approve,
            shared_gallery: link.shared_gallery,
            allowed_mime_prefixes: link.allowed_mime_prefixes,
            max_file_size_bytes: link.max_file_size_bytes,
            max_file_count: link.max_file_count,
            preset_tags: link.preset_tags,
            access_mode: link.access_mode,
            has_password: link.has_password,
            invite_emails: link.invite_emails,
            facilityIds: link.facilities.map((f) => f.id),
            regionIds: link.regions.map((r) => r.id),
            collectionIds: linked.shown.map((c) => c.id),
            core: link.core,
          }}
        />
      </div>
    </div>
  );
}
