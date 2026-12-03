"use client";

import { confirmLeaveIfUploading } from "@/app/components/UploadManager";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDuplicatePrompt } from "@/app/components/DuplicateDialog";
import { TagInput } from "@/app/components/TagInput";
import { FacilityMultiSelect } from "@/app/components/FacilityPicker";
import { dropboxOauthHref, importDropboxWithDupCheck, type DropboxImportMetadata } from "@/app/components/dropboxImport";
import type { Facility } from "@/lib/assets";
import { extensionFileRefs } from "@/lib/dropbox";
import { CreatorPicker } from "@/app/components/CreatorPicker";
import { CREATORS_REQUIRED, type AssetCreator } from "@/lib/creator-rules";

const field = "field mt-1 w-full";

export function DropboxExtensionForm({
  facilities,
  fileIds,
  requireRole,
  error,
  me,
}: {
  facilities: Facility[];
  fileIds: string[];
  requireRole: string;
  error?: string;
  /** The signed-in person: the default "Who made this?". */
  me: { id: string; email: string; displayName?: string | null };
}) {
  const [busy, setBusy] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [facilityIds, setFacilityIds] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [uploadedBy, setUploadedBy] = useState("");
  const [creators, setCreators] = useState<AssetCreator[]>(() => [{ user_id: me.id, name: me.displayName || me.email, email: me.email }]);
  const [session, setSession] = useState<{ connected: boolean; oauth: boolean } | null>(null);
  const { prompt, dialog } = useDuplicatePrompt(true);
  const router = useRouter();
  const metadataRef = useRef<DropboxImportMetadata>({ facilityIds, uploadedBy: "", tags, tagInput, creators });
  useEffect(() => {
    metadataRef.current = { facilityIds, uploadedBy: uploadedBy.trim(), tags, tagInput, creators };
  });

  const returnTo =
    fileIds.length > 0
      ? `/dropbox/extension?file_id=${encodeURIComponent(fileIds.join(","))}${
          requireRole ? `&require_role=${encodeURIComponent(requireRole)}` : ""
        }`
      : "/dropbox/extension";

  useEffect(() => {
    let cancelled = false;
    fetch("/api/dropbox/session", { credentials: "include" })
      .then((res) => res.json())
      .then((data: { connected?: boolean; oauth?: boolean }) => {
        if (!cancelled) setSession({ connected: Boolean(data.connected), oauth: Boolean(data.oauth) });
      })
      .catch(() => {
        if (!cancelled) setSession({ connected: false, oauth: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (fileIds.length === 0) {
      setClientError("Dropbox did not pass a file. Open a file on dropbox.com and choose Send to ALMDAM.");
      return;
    }
    if (creators.length === 0) {
      setClientError(CREATORS_REQUIRED);
      return;
    }
    setBusy(true);
    setClientError(null);
    try {
      const result = await importDropboxWithDupCheck({
        files: extensionFileRefs(fileIds),
        // Read when the import is sent, so edits made during the duplicate check are kept.
        metadata: () => ({ ...metadataRef.current }),
        prompt,
      });
      if ("empty" in result) {
        setBusy(false);
        setClientError(result.skippedAsCopies > 0 ? "These files are already in ALMDAM." : "No files imported.");
        return;
      }
      // Background imports show their progress on Upload.
      router.push(result.jobs > 0 ? "/upload" : result.redirect);
    } catch (err) {
      setBusy(false);
      const code = err && typeof err === "object" && "code" in err ? String((err as { code?: string }).code) : "";
      if (code === "dropbox_auth") {
        void confirmLeaveIfUploading().then((ok) => {
          if (ok) window.location.href = dropboxOauthHref(returnTo);
        });
        return;
      }
      setClientError(err instanceof Error ? err.message : "Dropbox import failed.");
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 card p-6">
      {dialog}
      <h1 className="text-lg font-semibold text-secondary">Send to ALMDAM</h1>
      <p className="text-sm text-ink-muted">
        Dropbox Extension import. Files are fetched on the server, stored in Cloudflare R2, and created as{" "}
        <strong>pending</strong> for Review — same pipeline as staff upload (duplicate check, facilities, tags).
        Big files (videos, large photos) copy straight from Dropbox into storage; their progress shows on Upload.
        Native Finder / Explorer shell extensions are not built.
      </p>

      {(clientError || error) && (
        <p role="alert" className="alert alert-danger">
          {clientError ?? error}
        </p>
      )}

      {fileIds.length === 0 ? (
        <p className="text-sm text-ink-muted">
          No file was attached. On dropbox.com use Open or Share → ALMDAM after connecting Dropbox below. To import
          several files at once, use the Dropbox control on{" "}
          <a href="/upload" className="link">
            /upload
          </a>
          .
        </p>
      ) : (
        <p className="text-sm">
          {fileIds.length} Dropbox file{fileIds.length === 1 ? "" : "s"} ready to import.
        </p>
      )}

      <label className="block text-sm">
        <span className="field-label">Facilities (optional)</span>
        <FacilityMultiSelect
          facilities={facilities}
          value={facilityIds}
          onChange={setFacilityIds}
          placeholder="No facility / unassigned"
        />
      </label>

      <div className="text-sm">
        <span id="dropbox-creators-label" className="field-label">
          Who made this?
        </span>
        <CreatorPicker value={creators} onChange={setCreators} disabled={busy} labelledBy="dropbox-creators-label" />
        <span className="field-hint">ALMDAM people or anyone else (a freelancer or an agency). At least one.</span>
      </div>

      <label className="block text-sm">
        <span className="field-label">Uploaded by (optional display name)</span>
        <input
          type="text"
          className={field}
          value={uploadedBy}
          onChange={(e) => setUploadedBy(e.target.value)}
          placeholder="Name"
        />
      </label>

      <label className="block text-sm">
        <span className="field-label">Descriptive tags (optional)</span>
        <TagInput
          tags={tags}
          input={tagInput}
          onChange={(nextTags, nextInput) => {
            setTags(nextTags);
            setTagInput(nextInput);
          }}
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={busy || fileIds.length === 0}
          className="btn btn-primary"
        >
          {busy ? "Importing…" : "Send to ALMDAM"}
        </button>
        {session?.oauth ? (
          <a href={dropboxOauthHref(returnTo)} className="text-sm link">
            {session.connected ? "Reconnect Dropbox" : "Connect Dropbox"}
          </a>
        ) : (
          <span className="text-xs text-ink-muted">Set DROPBOX_APP_SECRET to enable Connect Dropbox.</span>
        )}
      </div>
    </form>
  );
}
