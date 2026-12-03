/**
 * Renaming a file before approval (Review page fixes, item 4). Pure: no database or network.
 *
 * The approver edits the name people see (`assets.filename`); the extension always stays the one the
 * file was uploaded with, so a PNG keeps ".png" whatever is typed. The name each version was uploaded
 * with stays on its version row (`asset_versions.filename`) for reference. Who may rename: the same
 * people who may edit labels (Edit tags).
 */

export const FILE_NAME_MAX = 200;

export const FILE_NAME_REQUIRED = "Enter a file name.";
export const FILE_NAME_TOO_LONG = `File names must be ${FILE_NAME_MAX} characters or fewer.`;

/** Extensions that name a file type. Typed at the end of a new name, they are dropped (the type cannot change). */
const TYPE_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "svg", "psd", "ai", "eps",
  "pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "txt", "csv", "zip", "mp4", "mov", "m4v", "webm", "avi",
  "mkv", "mp3", "wav", "m4a", "indd", "idml",
]);

/** "Spring flyer.final.png" → { base: "Spring flyer.final", ext: ".png" }. No extension: ext "". */
export function splitFilename(filename: string): { base: string; ext: string } {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return { base: filename, ext: "" };
  const ext = filename.slice(dot);
  if (!/^\.[A-Za-z0-9]{1,8}$/.test(ext)) return { base: filename, ext: "" };
  return { base: filename.slice(0, dot), ext };
}

function cleanName(value: string): string {
  return Array.from(value)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .replace(/[\\/]+/g, "-")
    .trim()
    .replace(/\s+/g, " ");
}

export type RenameResult = { ok: true; filename: string; changed: boolean } | { ok: false; error: string };

/**
 * The new file name from what was typed (with or without the extension), keeping `current`'s
 * extension. Slashes become dashes; control characters go.
 */
export function renameFile(input: unknown, current: string): RenameResult {
  if (typeof input !== "string") return { ok: false, error: FILE_NAME_REQUIRED };
  const { ext } = splitFilename(current);
  let base = cleanName(input);
  // Only an extension (".png"): there is no name.
  if (/^\.[A-Za-z0-9]{1,8}$/.test(base) && (base.toLowerCase() === ext.toLowerCase() || TYPE_EXTENSIONS.has(base.slice(1).toLowerCase()))) {
    return { ok: false, error: FILE_NAME_REQUIRED };
  }
  const typed = splitFilename(base);
  if (typed.ext && (typed.ext.toLowerCase() === ext.toLowerCase() || TYPE_EXTENSIONS.has(typed.ext.slice(1).toLowerCase()))) {
    base = typed.base.trim();
  }
  base = base.replace(/[.\s]+$/, "");
  if (!base) return { ok: false, error: FILE_NAME_REQUIRED };
  const filename = `${base}${ext}`;
  if (filename.length > FILE_NAME_MAX) return { ok: false, error: FILE_NAME_TOO_LONG };
  return { ok: true, filename, changed: filename !== current };
}
