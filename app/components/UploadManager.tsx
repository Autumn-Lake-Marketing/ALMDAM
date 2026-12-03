"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DuplicateChoice } from "@/app/components/DuplicateDialog";
import type { FileProgress, HashedFile } from "@/app/components/uploadBatch";
import { showToast } from "@/app/components/ui/ToastHost";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";
import type { UploadSignResponse } from "@/lib/upload-sign";
import type { DuplicateMatch } from "@/lib/content-sha256";
import type { AssetCreator } from "@/lib/creator-rules";
import { creatorPayload } from "@/app/components/CreatorPicker";
import { refreshAfterUpload } from "@/app/components/reviewRefresh";

export type UploadJobStatus = "queued" | "checking" | "duplicate" | "uploading" | "done" | "failed";

export type UploadJob = {
  id: string;
  file: File;
  status: UploadJobStatus;
  progress: FileProgress;
  error?: string;
  /** For duplicate check: if this is replacing an existing asset */
  replacesAssetId?: string;
  /** Set once the file has been read and hashed (done in the background, not on Submit). */
  hashedFile?: HashedFile;
  /** An existing asset this file matches. The person picks what to do in the sidebar. */
  duplicate?: DuplicateMatch;
  /** The duplicate check already ran, so a retry does not ask again. */
  dupChecked?: boolean;
};

export type UploadBatch = {
  id: string;
  jobs: UploadJob[];
  metadata: {
    facilityIds?: string[];
    /** Regions (Settings → Library → Regions), new files only. */
    regionIds?: string[];
    uploadedBy?: string;
    tags?: string;
    expiresOn?: string;
    expiryAction?: "restrict" | "archive";
    uploadLinkToken?: string;
    submitterName?: string;
    submitterEmail?: string;
    presetTags?: string[];
    /** "Who made this?" (staff uploads). */
    creators?: readonly AssetCreator[];
  };
  status: "preparing" | "uploading" | "done" | "failed";
  createdAt: number;
  /** A link the rail offers once files are in, e.g. "Go to Review" for people with the Review queue. */
  followUp?: { href: string; label: string };
};

type UploadManagerContextValue = {
  batches: UploadBatch[];
  addBatch: (batch: Omit<UploadBatch, "id" | "createdAt" | "status">) => string;
  removeBatch: (id: string) => void;
  retryJob: (batchId: string, jobId: string) => void;
  decideDuplicate: (jobId: string, choice: DuplicateChoice) => void;
  hasActiveUploads: boolean;
};

const UploadManagerContext = createContext<UploadManagerContextValue | null>(null);

export function useUploadManager() {
  const ctx = useContext(UploadManagerContext);
  if (!ctx) throw new Error("useUploadManager must be used within UploadManagerProvider");
  return ctx;
}

let uploadsActive = false;
/** The person already agreed to leave: the browser's own unload box does not ask again. */
let leaveConfirmed = false;

/** "Leave and cancel uploads?" in ALMDAM's own dialog (item 5); true when the person chooses to leave. */
function askToLeave(): Promise<boolean> {
  return confirmDialog({
    title: "Leave and cancel uploads?",
    body: "Uploads are still in progress. Leaving this page cancels them.",
    confirmLabel: "Leave anyway",
    cancelLabel: "Stay",
    tone: "danger",
  }).then((ok) => {
    if (ok) leaveConfirmed = true;
    return ok;
  });
}

/** For code that assigns window.location: resolves true when it is safe to leave (or the person agreed). */
export function confirmLeaveIfUploading(): Promise<boolean> {
  return uploadsActive ? askToLeave() : Promise.resolve(true);
}

/** Next's <Link> renders a plain anchor; only cross-origin and non-app anchors reload the page. */
function isHardNavigation(a: HTMLAnchorElement, url: URL): boolean {
  if (url.origin !== window.location.origin) return true;
  return a.hasAttribute("data-hard-nav") || url.pathname.startsWith("/auth/");
}

let nextBatchId = 1;
let nextJobId = 1;

function generateBatchId() {
  return `batch-${nextBatchId++}-${Date.now()}`;
}

function generateJobId() {
  return `job-${nextJobId++}-${Date.now()}`;
}

/** The upload code, loaded on first use (and kept: the same promise for later batches). */
let uploadCode: Promise<
  [typeof import("@/app/components/uploadBatch"), typeof import("@/app/components/fileHash"), typeof import("@/app/components/DuplicateDialog")]
> | null = null;
function loadUploadCode() {
  uploadCode ??= Promise.all([
    import("@/app/components/uploadBatch"),
    import("@/app/components/fileHash"),
    import("@/app/components/DuplicateDialog"),
  ]).catch((error: unknown) => {
    uploadCode = null;
    throw error;
  });
  return uploadCode;
}

export function UploadManagerProvider({ children }: { children: React.ReactNode }) {
  const [batches, setBatches] = useState<UploadBatch[]>([]);
  const router = useRouter();
  const processingRef = useRef(false);
  const decisions = useRef(new Map<string, (choice: DuplicateChoice) => void>());

  const updateBatch = useCallback((batchId: string, updater: (batch: UploadBatch) => UploadBatch) => {
    setBatches((prev) => prev.map((b) => (b.id === batchId ? updater(b) : b)));
  }, []);

  const updateJob = useCallback(
    (batchId: string, jobId: string, updater: (job: UploadJob) => UploadJob) => {
      updateBatch(batchId, (batch) => ({
        ...batch,
        jobs: batch.jobs.map((j) => (j.id === jobId ? updater(j) : j)),
      }));
    },
    [updateBatch],
  );

  const processBatch = useCallback(
    async (batch: UploadBatch) => {
      const { id: batchId, metadata } = batch;
      // The upload code (hashing, the R2 transfer, duplicate checks) loads the first
      // time someone sends files, not with every page (Nov 12 speed list, item 8).
      let code: Awaited<ReturnType<typeof loadUploadCode>>;
      try {
        code = await loadUploadCode();
      } catch {
        // The code could not be fetched (offline, a new deploy): the files fail with a retry.
        for (const job of batch.jobs) {
          updateJob(batchId, job.id, (j) => (j.status === "queued" ? { ...j, status: "failed", error: "Upload failed, please try again." } : j));
        }
        updateBatch(batchId, (b) => ({ ...b, status: "failed" }));
        return;
      }
      const [{ mapPool, resumeFor, UPLOAD_FAILED, uploadFiles, uploadNewVersion, VERSION_UPLOAD_CONCURRENCY }, { hashFile }, { lookupDuplicates }] =
        code;
      /** Files recorded in this run (new files and new versions). */
      let recorded = 0;

      async function uploadGroup(group: UploadJob[]) {
        const newUploads = group.filter((j) => !j.replacesAssetId && j.hashedFile);
        const versionUploads = group.filter((j) => j.replacesAssetId && j.hashedFile);
        if (newUploads.length > 0) {
          try {
            const signRes = await fetch("/api/upload/sign", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                count: newUploads.length,
                facility_ids: metadata.facilityIds ?? [],
                mimes: newUploads.map((j) => j.file.type),
                sizes: newUploads.map((j) => j.file.size),
                resume: resumeFor(
                  newUploads.map((j) => j.file),
                  metadata.uploadLinkToken ? { uploadLinkToken: metadata.uploadLinkToken } : {},
                ),
                ...(metadata.uploadLinkToken ? { upload_link_token: metadata.uploadLinkToken } : {}),
              }),
            });

            const signed = (await signRes.json()) as UploadSignResponse;
            if (!signRes.ok) {
              // Mark all jobs as failed
              for (const job of newUploads) {
                updateJob(batchId, job.id, (j) => ({
                  ...j,
                  status: "failed",
                  error: signed.error ?? UPLOAD_FAILED,
                }));
              }
              throw new Error(signed.error ?? UPLOAD_FAILED);
            }

            // Upload files
            const { succeeded, failed } = await uploadFiles(
              newUploads.map((j) => j.hashedFile!),
              signed,
              {
                ctx: metadata.uploadLinkToken ? { uploadLinkToken: metadata.uploadLinkToken } : {},
                onProgress: (i, progress) => {
                  const job = newUploads[i];
                  if (job) {
                    updateJob(batchId, job.id, (j) => ({ ...j, progress, status: "uploading" }));
                  }
                },
              },
            );

            // Mark failed jobs
            for (const fail of failed) {
              const job = newUploads.find((j) => j.file.name === fail.name);
              if (job) {
                updateJob(batchId, job.id, (j) => ({
                  ...j,
                  status: "failed",
                  error: fail.error,
                }));
              }
            }

            // Register succeeded uploads
            if (succeeded.length > 0) {
              const completeRes = await fetch("/api/upload", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  ...(metadata.uploadLinkToken
                    ? {
                        upload_link_token: metadata.uploadLinkToken,
                        submitter_name: metadata.submitterName ?? "",
                        submitter_email: metadata.submitterEmail ?? "",
                        preset_tags: metadata.presetTags ?? [],
                        ...(metadata.creators ? { creators: creatorPayload(metadata.creators) } : {}),
                      }
                    : {
                        uploaded_by: metadata.uploadedBy ?? "",
                        expires_on: metadata.expiresOn ?? "",
                        expiry_action: metadata.expiryAction ?? "restrict",
                        ...(metadata.creators ? { creators: creatorPayload(metadata.creators) } : {}),
                      }),
                  facility_ids: metadata.facilityIds ?? [],
                  ...(metadata.regionIds?.length ? { region_ids: metadata.regionIds } : {}),
                  tags: metadata.tags ?? "",
                  assets: succeeded,
                }),
              });

              if (!completeRes.ok) {
                const complete = (await completeRes.json()) as { error?: string };
                throw new Error(complete.error ?? UPLOAD_FAILED);
              }

              // Mark succeeded jobs as done
              for (const asset of succeeded) {
                const job = newUploads.find((j) => j.hashedFile?.file.name === asset.filename);
                if (job) {
                  updateJob(batchId, job.id, (j) => ({ ...j, status: "done" }));
                }
              }
              recorded += succeeded.length;
            }
          } catch (err) {
            // Any jobs not already marked failed should be marked failed now
            for (const job of newUploads) {
              updateJob(batchId, job.id, (j) =>
                j.status === "failed" ? j : { ...j, status: "failed", error: err instanceof Error ? err.message : UPLOAD_FAILED },
              );
            }
          }
        }

        // New versions go a few at a time, like new files (Nov 12 speed list, item 16).
        await mapPool(versionUploads, VERSION_UPLOAD_CONCURRENCY, async (job) => {
          if (!job.hashedFile || !job.replacesAssetId) return;
          try {
            updateJob(batchId, job.id, (j) => ({ ...j, status: "uploading" }));
            await uploadNewVersion({
              assetId: job.replacesAssetId,
              file: job.file,
              content_sha256: job.hashedFile.content_sha256,
              uploadedBy: metadata.uploadedBy,
              uploadLinkToken: metadata.uploadLinkToken,
              onProgress: (progress) => {
                updateJob(batchId, job.id, (j) => ({ ...j, progress }));
              },
            });
            updateJob(batchId, job.id, (j) => ({ ...j, status: "done" }));
            recorded += 1;
          } catch (err) {
            updateJob(batchId, job.id, (j) => ({
              ...j,
              status: "failed",
              error: err instanceof Error ? err.message : UPLOAD_FAILED,
            }));
          }
        });
      }

      // Everything slow happens here, after Submit has already handed off and the page has moved on:
      // read and hash each file, ask the server about duplicates, then upload.
      const todo = batch.jobs.filter((j) => j.status === "queued");
      const hashed = (
        await mapPool(todo, 2, async (job): Promise<UploadJob | null> => {
          if (job.hashedFile) return job;
          const checking = (loaded: number): FileProgress => ({
            phase: "checking",
            loaded,
            total: job.file.size,
            note: "Checking the file…",
          });
          updateJob(batchId, job.id, (j) => ({ ...j, status: "checking", progress: checking(0) }));
          try {
            const content_sha256 = await hashFile(job.file, (done) =>
              updateJob(batchId, job.id, (j) => ({ ...j, progress: checking(done) })),
            );
            const hashedFile = { file: job.file, content_sha256 };
            updateJob(batchId, job.id, (j) => ({ ...j, hashedFile }));
            return { ...job, hashedFile };
          } catch {
            updateJob(batchId, job.id, (j) => ({
              ...j,
              status: "failed",
              error: "Could not read this file. Check that it is still there, then retry.",
            }));
            return null;
          }
        })
      ).filter((j): j is UploadJob => j !== null);

      let matches: Record<string, DuplicateMatch> = {};
      const toCheck = hashed.filter((j) => !j.dupChecked && !j.replacesAssetId);
      let checked = hashed;
      if (toCheck.length > 0) {
        try {
          matches = await lookupDuplicates(
            toCheck.map((j) => j.hashedFile!),
            metadata.uploadLinkToken,
          );
          for (const job of toCheck) updateJob(batchId, job.id, (j) => ({ ...j, dupChecked: true }));
        } catch (err) {
          const message = err instanceof Error ? err.message : UPLOAD_FAILED;
          for (const job of toCheck) {
            updateJob(batchId, job.id, (j) => ({ ...j, status: "failed", error: message }));
          }
          checked = hashed.filter((j) => !toCheck.includes(j));
        }
      }
      const askFirst = toCheck.filter((j) => checked.includes(j) && matches[j.hashedFile!.content_sha256]);
      const cleanJobs = checked.filter((j) => !askFirst.includes(j));
      for (const job of cleanJobs) updateJob(batchId, job.id, (j) => ({ ...j, status: "queued" }));

      let skipped = 0;
      const cleanRun = uploadGroup(cleanJobs);
      const askedRun = (async () => {
        const chosen = (
          await Promise.all(
            askFirst.map(async (job): Promise<UploadJob | null> => {
              const match = matches[job.hashedFile!.content_sha256];
              updateJob(batchId, job.id, (j) => ({ ...j, status: "duplicate", duplicate: match }));
              const choice = await new Promise<DuplicateChoice>((resolve) => {
                decisions.current.set(job.id, resolve);
              });
              if (choice === "skip") {
                skipped += 1;
                updateBatch(batchId, (b) => ({ ...b, jobs: b.jobs.filter((j) => j.id !== job.id) }));
                return null;
              }
              const replacesAssetId = choice === "version" ? match.id : undefined;
              updateJob(batchId, job.id, (j) => ({ ...j, status: "queued", duplicate: undefined, replacesAssetId }));
              return { ...job, replacesAssetId };
            }),
          )
        ).filter((j): j is UploadJob => j !== null);
        await uploadGroup(chosen);
      })();
      await Promise.all([cleanRun, askedRun]);

      if (skipped > 0 && skipped === batch.jobs.length) {
        showToast({ text: "Nothing was uploaded. Every file was skipped as a duplicate." });
        setBatches((prev) => prev.filter((b) => b.id !== batchId));
        return;
      }

      // Mark batch as done or failed
      updateBatch(batchId, (b) => {
        const allDone = b.jobs.every((j) => j.status === "done" || j.status === "failed");
        const anyFailed = b.jobs.some((j) => j.status === "failed");
        return {
          ...b,
          status: allDone ? (anyFailed ? "failed" : "done") : b.status,
        };
      });
      // Staff files are in Review now: fetch the open page again so Review lists, counts, and the
      // header badge show them (a Review page with unsaved edits shows a notice instead).
      if (recorded > 0 && !metadata.uploadLinkToken) refreshAfterUpload(router);
    },
    [updateBatch, updateJob, router],
  );

  // Process queue
  useEffect(() => {
    if (processingRef.current) return;

    const nextBatch = batches.find((b) => b.status === "preparing");
    if (!nextBatch) return;

    processingRef.current = true;
    updateBatch(nextBatch.id, (b) => ({ ...b, status: "uploading" }));

    processBatch(nextBatch).finally(() => {
      processingRef.current = false;
    });
  }, [batches, processBatch, updateBatch]);

  const addBatch = useCallback((batch: Omit<UploadBatch, "id" | "createdAt" | "status">) => {
    const id = generateBatchId();
    const newBatch: UploadBatch = {
      ...batch,
      id,
      createdAt: Date.now(),
      status: "preparing",
      jobs: batch.jobs.map((j) => ({
        ...j,
        id: j.id || generateJobId(),
        status: "queued" as const,
        progress: j.progress || { phase: "waiting", loaded: 0, total: j.file.size },
      })),
    };
    setBatches((prev) => [...prev, newBatch]);
    return id;
  }, []);

  const removeBatch = useCallback((id: string) => {
    setBatches((prev) => prev.filter((b) => b.id !== id));
  }, []);

  const retryJob = useCallback(
    (batchId: string, jobId: string) => {
      updateJob(batchId, jobId, (j) => ({
        ...j,
        status: "queued",
        error: undefined,
        progress: { phase: "waiting", loaded: 0, total: j.file.size },
      }));
      // Restart the batch
      updateBatch(batchId, (b) => ({ ...b, status: "preparing" }));
    },
    [updateBatch, updateJob],
  );

  const decideDuplicate = useCallback((jobId: string, choice: DuplicateChoice) => {
    const resolve = decisions.current.get(jobId);
    decisions.current.delete(jobId);
    resolve?.(choice);
  }, []);

  const hasActiveUploads = batches.some((b) => b.status === "preparing" || b.status === "uploading");

  // Warn before a reload, tab close, or hard navigation while anything is uploading.
  useEffect(() => {
    uploadsActive = hasActiveUploads;
    return () => {
      uploadsActive = false;
    };
  }, [hasActiveUploads]);

  useEffect(() => {
    if (!hasActiveUploads) return;
    // Closing or reloading the tab: only the browser's own box can ask then (no page can replace it).
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (leaveConfirmed) return;
      e.preventDefault();
      e.returnValue = "";
      return "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasActiveUploads]);

  // In-app guards: hard links (full page loads), sign-out forms, and window.location assignments
  // would end the upload, so ask first. Client-side <Link> navigation keeps the manager mounted.
  useEffect(() => {
    if (!hasActiveUploads) return;
    // Each guard holds the navigation, asks in ALMDAM's own dialog, and carries on if the person agrees.
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin === window.location.origin && url.pathname === window.location.pathname && url.search === window.location.search) return;
      // Next <Link> clicks are handled client-side; only guard anchors that will reload.
      if (a.dataset.hardNav === undefined && !isHardNavigation(a, url)) return;
      e.preventDefault();
      e.stopPropagation();
      void askToLeave().then((ok) => {
        if (ok) window.location.assign(url.href);
      });
    }
    function onSubmit(e: SubmitEvent) {
      const form = e.target as HTMLFormElement | null;
      if (!form || e.defaultPrevented) return;
      if (form.dataset.leaveGuard === undefined || leaveConfirmed) return;
      e.preventDefault();
      e.stopPropagation();
      const submitter = e.submitter;
      void askToLeave().then((ok) => {
        if (!ok || !form.isConnected) return;
        form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
      });
    }
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("submit", onSubmit, true);
    };
  }, [hasActiveUploads]);

  return (
    <UploadManagerContext.Provider value={{ batches, addBatch, removeBatch, retryJob, decideDuplicate, hasActiveUploads }}>
      {children}
    </UploadManagerContext.Provider>
  );
}
