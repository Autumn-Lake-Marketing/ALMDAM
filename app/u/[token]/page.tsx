import { cookies } from "next/headers";
import { connection } from "next/server";
import { LinkAccessGate } from "@/app/components/LinkAccessGate";
import { PublicDropForm } from "@/app/components/PublicDropForm";
import { PublicMessage, PublicShell } from "@/app/components/ui/PublicShell";
import { listFacilities } from "@/lib/assets";
import { listRegions } from "@/lib/regions";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { accessCookieName, readAccessSession } from "@/lib/link-access";
import { getFeatureFlags } from "@/lib/feature-flags";
import { senderRetentionNote } from "@/lib/rejected-purge";
import { maxOriginalBytes } from "@/lib/originals-config";
import { r2OriginalsActive } from "@/lib/originals";
import { getUploadLinkByToken, isLinkOpen, LINK_GONE_MESSAGE } from "@/lib/upload-links";
import { uploadSubmitterCookieName } from "@/lib/upload-submitter";
import { hashUploadSubmitter, listOwnRejectedUploads, listUploadLinkGallery } from "@/lib/upload-submitter-db";

export const metadata = { title: "Upload", robots: { index: false, follow: false } };

export default async function PublicDropPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  await connection();
  const flags = await getFeatureFlags();
  if (!flags.public_upload_links_enabled) {
    return <PublicMessage>Uploads are turned off.</PublicMessage>;
  }
  const { token } = await params;
  const link = await getUploadLinkByToken(token);

  if (!link || !isLinkOpen(link)) {
    return <PublicMessage>{LINK_GONE_MESSAGE}</PublicMessage>;
  }

  const cookieStore = await cookies();
  const access = readAccessSession(
    link,
    cookieStore.get(accessCookieName(link.token))?.value,
  );

  if (!access.granted) {
    return (
      <PublicShell width="max-w-lg">
        <div className="space-y-6">
          <h1 className="page-title">{link.name}</h1>
          <LinkAccessGate
            token={link.token}
            mode={link.access_mode === "invite_only" ? "invite_only" : "password"}
          />
        </div>
      </PublicShell>
    );
  }

  // "Needs changes" lists only files this browser sent (submitter cookie set on upload).
  // The shared gallery lists approved, unrestricted files only.
  const submitterHash = hashUploadSubmitter(cookieStore.get(uploadSubmitterCookieName(link.token))?.value);
  const [facilities, regions, ownRejected, gallery, r2] = await Promise.all([
    listFacilities(),
    listRegions(),
    listOwnRejectedUploads(link.id, submitterHash),
    link.shared_gallery ? listUploadLinkGallery(link.id) : Promise.resolve([]),
    r2OriginalsActive(),
  ]);
  const linkAssets = [...ownRejected, ...gallery];
  const media = await mediaDelivery({ assetIds: mediaIdsOf(linkAssets) });

  return (
    <PublicShell>
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="page-title">{link.name}</h1>
          {link.instructions ? (
            <p className="max-w-3xl whitespace-pre-wrap text-sm text-ink-muted">{link.instructions}</p>
          ) : (
            <p className="text-sm text-ink-muted">Drop files below to send them to the library.</p>
          )}
        </div>

        <PublicDropForm
          link={{
            token: link.token,
            require_name: link.require_name,
            require_email: link.require_email,
            require_creator: link.require_creator,
            allowed_mime_prefixes: link.allowed_mime_prefixes,
            max_file_size_bytes: link.max_file_size_bytes,
            max_file_count: link.max_file_count,
            preset_tags: link.preset_tags,
            access_email: access.email,
            shared_gallery: link.shared_gallery,
            core: link.core,
          }}
          facilities={facilities}
          regions={regions}
          globalMaxBytes={maxOriginalBytes(r2)}
          linkAssets={linkAssets.map((a) => {
            const shown = presentForClient("viewer", a, media);
            return {
              id: shown.id,
              filename: shown.filename,
              media: shown.media,
              mime_type: shown.mime_type,
              status: shown.status,
              rejection_reason: a.rejection_reason,
              purged: Boolean(a.purged_at),
              retentionNote: senderRetentionNote({
                enabled: flags.rejected_auto_delete_enabled,
                status: a.status,
                rejectedAt: a.rejected_at,
                purgedAt: a.purged_at,
              }),
            };
          })}
        />
      </div>
    </PublicShell>
  );
}
