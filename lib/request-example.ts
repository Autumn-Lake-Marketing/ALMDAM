import "server-only";
import { exampleAttachmentError, EXAMPLE_MAX_BYTES } from "./asset-request-rules";
import { setRequestExample } from "./asset-requests";
import { isMissingRelation } from "./pg-errors";
import { sniffReleaseForm } from "./photo-release-rules";
import {
  EXAMPLE_STORAGE_NOT_CONFIGURED,
  RequestExampleStorageError,
  removeRequestExample,
  requestExampleObjectPath,
  requestExampleStorageConfigured,
  uploadRequestExample,
} from "./request-example-storage";

export type PreparedExample = {
  bytes: Uint8Array;
  mime: string;
  ext: string;
  filename: string;
};

/** Check the file before the request row is created. */
export async function prepareRequestExample(
  file: File,
): Promise<{ error: string; status: number } | PreparedExample> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffReleaseForm(bytes);
  const message = exampleAttachmentError({ size: bytes.byteLength, sniffed });
  if (message) {
    return { error: message, status: bytes.byteLength > EXAMPLE_MAX_BYTES ? 413 : 415 };
  }
  if (!sniffed) return { error: "Example must be a JPEG, PNG, WebP, or PDF.", status: 415 };
  if (!requestExampleStorageConfigured()) {
    return { error: EXAMPLE_STORAGE_NOT_CONFIGURED, status: 503 };
  }
  return {
    bytes,
    mime: sniffed.mime,
    ext: sniffed.ext,
    filename: (file.name || `example.${sniffed.ext}`).slice(0, 200),
  };
}

export async function saveRequestExample(
  requestId: string,
  prepared: PreparedExample,
): Promise<{ error: string; status: number } | { ok: true }> {
  const path = requestExampleObjectPath(requestId, prepared.ext);
  try {
    await uploadRequestExample(path, prepared.bytes, prepared.mime);
    await setRequestExample(requestId, {
      path,
      filename: prepared.filename,
      mime: prepared.mime,
      size: prepared.bytes.byteLength,
    });
    return { ok: true };
  } catch (error) {
    await removeRequestExample(path);
    if (error instanceof RequestExampleStorageError || isMissingRelation(error)) {
      return { error: "The request was saved, but the example file could not be stored.", status: 503 };
    }
    throw error;
  }
}
