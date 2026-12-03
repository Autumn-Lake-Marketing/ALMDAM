import "server-only";

/**
 * Starts the video worker right away (Cloudinary removal, part C): a GitHub `repository_dispatch`
 * of type `video-previews` to the repository named in VIDEO_WORKER_GITHUB_REPO
 * (`owner/name`), with a fine-grained token in VIDEO_WORKER_GITHUB_TOKEN (that repository only,
 * "Contents: read and write"). Without them nothing is sent: the workflow's daily schedule, or
 * "Run workflow" in GitHub, picks the queue up instead. The dispatch carries no file data, only
 * the event type, on every upload that leaves work queued: the workflow's concurrency group keeps at
 * most one run waiting, so extra dispatches cost nothing. A failure is logged as a status only.
 */

export function videoDispatchConfigured(): boolean {
  return Boolean(process.env.VIDEO_WORKER_GITHUB_TOKEN?.trim() && /^[\w.-]+\/[\w.-]+$/.test(process.env.VIDEO_WORKER_GITHUB_REPO?.trim() ?? ""));
}

export async function dispatchVideoWorker(): Promise<"sent" | "skipped" | "failed"> {
  if (!videoDispatchConfigured()) return "skipped";
  const repo = (process.env.VIDEO_WORKER_GITHUB_REPO ?? "").trim();
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${(process.env.VIDEO_WORKER_GITHUB_TOKEN ?? "").trim()}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "almdam-video-worker",
      },
      body: JSON.stringify({ event_type: "video-previews" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 204) return "sent";
    console.error("[video-dispatch] GitHub answered", response.status);
    return "failed";
  } catch (error) {
    console.error("[video-dispatch] failed", error instanceof Error ? error.name : "error");
    return "failed";
  }
}
