/**
 * What POST /api/upload/sign answers. Client-safe types (no server code).
 *
 * Every file's original goes to Cloudflare R2 as a multipart upload the browser fills through
 * /api/upload/multipart. Nothing is sent to Cloudinary (Cloudinary removal, Nov 2026): the image
 * engine makes every preview and size from the R2 original.
 */

export type R2UploadSlot = { storage: "r2"; key: string; upload_id: string; part_size: number; resumed?: boolean };

export type UploadSignSlot = {
  /** The new asset's (or version's) id; it is also the slot in the R2 key. */
  public_id: string;
  original: R2UploadSlot;
};

export type UploadSignResponse = {
  uploads: UploadSignSlot[];
  /** Per-file cap the server applied (bytes). */
  max_bytes?: number;
  error?: string;
};
