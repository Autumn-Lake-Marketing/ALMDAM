/**
 * The upload's heavy work off the page's thread (Nov 12, 2026 speed list, item 8): the file's
 * SHA-256 (the incremental hash of a big file is pure JavaScript and would freeze the tab) and the
 * reduced copy of a big photo (drawing a 50 MP picture on a canvas). One request at a time per
 * message id; answers `{ id, ok, value | error }`, and `{ id, progress }` while hashing.
 */
import { hashFileContents } from "./fileHashCore";
import { reduceImage } from "./reduceImage";

type Request = { id: number; kind: "hash"; file: File } | { id: number; kind: "reduce"; file: File };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (event) => {
  const request = event.data;
  const work =
    request.kind === "hash"
      ? hashFileContents(request.file, (hashed, total) => scope.postMessage({ id: request.id, progress: [hashed, total] }))
      : reduceImage(request.file);
  work.then(
    (value) => scope.postMessage({ id: request.id, ok: true, value }),
    (error: unknown) => scope.postMessage({ id: request.id, ok: false, error: error instanceof Error ? error.message : "failed" }),
  );
};
