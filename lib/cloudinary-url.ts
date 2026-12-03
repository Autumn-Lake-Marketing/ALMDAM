/**
 * Splitting a stored Cloudinary-style delivery URL into its parts. Pure, no env, no signing, no
 * secrets: Cloudinary is retired (Nov 2026), but the stored `cloudinary_url` strings are still the
 * transform keys the image engine reads. Moved here unchanged from lib/cloudinary-sign.ts when the
 * signing code was deleted; an `s--…--` component on an old stored URL is skipped, never made.
 */

const DELIVERY_RE =
  /^(https?:\/\/res\.cloudinary\.com\/[^/?#]+\/(?:image|video|raw)\/(?:upload|private|authenticated)\/)([^?#]*)([?#].*)?$/i;
const SIGNATURE_RE = /^s--[A-Za-z0-9_-]{8,32}--$/;
const VERSION_RE = /^v\d+$/;
/** One transformation parameter: `c_fill`, `t_almdam_grid`, `l_text:…`, `fl_attachment:…`, `$var_…`. */
const TRANSFORM_PARAM_RE = /^(?:[a-z]{1,4}_|\$[a-z])/i;

export type DeliveryParts = {
  /** `https://res.cloudinary.com/<cloud>/<resource>/<type>/` */
  prefix: string;
  transformation: string;
  version: string | null;
  /** Public id with extension, as it appears (encoded) in the URL. */
  source: string;
  suffix: string;
};

function isTransformationComponent(component: string): boolean {
  if (!component || VERSION_RE.test(component)) return false;
  return component.split(",").every((param) => TRANSFORM_PARAM_RE.test(param));
}

/** Split a res.cloudinary.com delivery URL. Null for anything else (local files, other hosts). */
export function parseDeliveryUrl(url: string): DeliveryParts | null {
  const match = DELIVERY_RE.exec(url.trim());
  if (!match) return null;
  const parts = match[2].split("/").filter((part) => part.length > 0);
  if (parts[0] && SIGNATURE_RE.test(parts[0])) parts.shift();
  if (parts.length === 0) return null;
  const versionAt = parts.findIndex((part) => VERSION_RE.test(part));
  let transformEnd: number;
  let version: string | null = null;
  let sourceStart: number;
  if (versionAt >= 0 && versionAt < parts.length - 1) {
    transformEnd = versionAt;
    version = parts[versionAt];
    sourceStart = versionAt + 1;
  } else {
    let i = 0;
    while (i < parts.length - 1 && isTransformationComponent(parts[i])) i++;
    transformEnd = i;
    sourceStart = i;
  }
  const source = parts.slice(sourceStart).join("/");
  if (!source) return null;
  return {
    prefix: match[1],
    transformation: parts.slice(0, transformEnd).join("/"),
    version,
    source,
    suffix: match[3] ?? "",
  };
}
