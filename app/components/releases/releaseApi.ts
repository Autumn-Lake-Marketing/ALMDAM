/** Small fetch helpers shared by the release screens. Errors surface the server's message. */
export async function sendJson(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed.");
  return data;
}

export async function uploadReleaseFormFile(releaseId: string, file: File): Promise<void> {
  const fd = new FormData();
  fd.set("file", file);
  const res = await fetch(`/api/releases/${releaseId}/form`, { method: "POST", body: fd });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "Could not upload the signed form.");
  }
}

export function linkRelease(releaseId: string, assetId: string) {
  return sendJson(`/api/releases/${releaseId}/assets`, "POST", { asset_id: assetId });
}

export function unlinkRelease(releaseId: string, assetId: string) {
  return sendJson(`/api/releases/${releaseId}/assets`, "DELETE", { asset_id: assetId });
}
