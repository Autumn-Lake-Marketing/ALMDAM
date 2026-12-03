/**
 * What the file-type card says for a file with no preview picture (types the image engine cannot
 * draw: videos before their preview exists, PSD, HEIC, BMP, archives, documents, and anything
 * over the engine's 150 MB cap). Pure; shared by every place a preview appears.
 */

export type FileCardKind = "image" | "video" | "audio" | "archive" | "document";

const KINDS: Record<string, { kind: FileCardKind; label: string }> = {
  PSD: { kind: "image", label: "Photoshop file" },
  PSB: { kind: "image", label: "Photoshop file" },
  HEIC: { kind: "image", label: "HEIC photo" },
  HEIF: { kind: "image", label: "HEIF photo" },
  BMP: { kind: "image", label: "Bitmap image" },
  TIF: { kind: "image", label: "TIFF image" },
  TIFF: { kind: "image", label: "TIFF image" },
  JPG: { kind: "image", label: "Photo" },
  JPEG: { kind: "image", label: "Photo" },
  PNG: { kind: "image", label: "Image" },
  WEBP: { kind: "image", label: "Image" },
  GIF: { kind: "image", label: "Image" },
  SVG: { kind: "image", label: "Vector image" },
  EPS: { kind: "image", label: "Vector artwork" },
  AI: { kind: "image", label: "Illustrator file" },
  INDD: { kind: "document", label: "InDesign file" },
  MP4: { kind: "video", label: "Video" },
  MOV: { kind: "video", label: "Video" },
  M4V: { kind: "video", label: "Video" },
  AVI: { kind: "video", label: "Video" },
  MKV: { kind: "video", label: "Video" },
  WEBM: { kind: "video", label: "Video" },
  MP3: { kind: "audio", label: "Audio" },
  WAV: { kind: "audio", label: "Audio" },
  M4A: { kind: "audio", label: "Audio" },
  ZIP: { kind: "archive", label: "ZIP archive" },
  RAR: { kind: "archive", label: "Archive" },
  "7Z": { kind: "archive", label: "Archive" },
  PDF: { kind: "document", label: "PDF" },
  DOC: { kind: "document", label: "Word document" },
  DOCX: { kind: "document", label: "Word document" },
  XLS: { kind: "document", label: "Spreadsheet" },
  XLSX: { kind: "document", label: "Spreadsheet" },
  CSV: { kind: "document", label: "Spreadsheet" },
  PPT: { kind: "document", label: "Presentation" },
  PPTX: { kind: "document", label: "Presentation" },
  TXT: { kind: "document", label: "Text file" },
};

/** Upper-case extension of a file name, at most 6 characters, or "". */
export function fileExtension(name: string): string {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return "";
  return name.slice(i + 1).toUpperCase().slice(0, 6);
}

/** The card's type label and icon kind. Unknown types read "File". */
export function fileTypeCard(name: string): { ext: string; kind: FileCardKind; label: string } {
  const ext = fileExtension(name);
  const known = KINDS[ext];
  return { ext, kind: known?.kind ?? "document", label: known?.label ?? "File" };
}
