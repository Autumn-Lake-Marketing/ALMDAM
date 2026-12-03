/**
 * Marketing Portal read API: the fixed parts of the answers (endpoint list, template art, fonts).
 * Pure and static; lib/portal-auth-rules.test.ts checks every file listed here exists under
 * public/ and that every file in public/brand/templates is listed.
 */

export const PORTAL_API_VERSION = "v1";
export const PORTAL_API_PREFIX = "/api/portal/v1";

export type PortalEndpointInfo = { method: "GET"; path: string; returns: string };

export const PORTAL_ENDPOINTS: readonly PortalEndpointInfo[] = [
  { method: "GET", path: PORTAL_API_PREFIX, returns: "This index: endpoints, link lifetime, and a live data-quality note." },
  { method: "GET", path: `${PORTAL_API_PREFIX}/facilities`, returns: "Every facility's printed details, its Branding kit link, and Corporate's details." },
  { method: "GET", path: `${PORTAL_API_PREFIX}/facilities/{id}`, returns: "One facility (id is the facility details id); 404 when unknown." },
  {
    method: "GET",
    path: `${PORTAL_API_PREFIX}/facilities/{id}/logos`,
    returns: "The facility's linked Branding kit with its approved, unexpired logos; kit_linked false and kits [] when none is linked.",
  },
  { method: "GET", path: `${PORTAL_API_PREFIX}/kits`, returns: "Every Branding kit: id, name, section, approved logo count, linked facility ids." },
  {
    method: "GET",
    path: `${PORTAL_API_PREFIX}/kits/{id}/logos`,
    returns: "One kit's approved, unexpired logos (id is a kit id, or corporate for every Corporate kit); 404 when unknown.",
  },
  { method: "GET", path: `${PORTAL_API_PREFIX}/regions`, returns: "Every region (id, name)." },
  { method: "GET", path: `${PORTAL_API_PREFIX}/templates`, returns: "Brand template items, envelope styles, Corporate's details, and the public template art." },
  { method: "GET", path: `${PORTAL_API_PREFIX}/fonts`, returns: "Font metadata: Figtree (shipped stand-in) and Proxima Nova (design face, not available)." },
];

export type TemplateArtFile = {
  key: string;
  path: string;
  mime: "image/svg+xml" | "image/png";
  purpose: string;
};

/**
 * Fixed brand art the templates use (lib/brand-template-assets.ts). Public static files: `.svg`
 * and `.png` skip the sign-in proxy (proxy.ts matcher), so the absolute URL works with no session.
 */
export const TEMPLATE_ART: readonly TemplateArtFile[] = [
  { key: "tagline", path: "/brand/templates/keep-good-going.svg", mime: "image/svg+xml", purpose: "\"Keep good going.\" script tagline (letterhead, name tag)." },
  { key: "taglineVertical", path: "/brand/templates/keep-good-going-vertical.svg", mime: "image/svg+xml", purpose: "The tagline turned to read bottom to top (business card front)." },
  { key: "taglineEmail", path: "/brand/templates/keep-good-going-email.png", mime: "image/png", purpose: "The tagline as a PNG for email signatures." },
  { key: "taglineSand", path: "/brand/templates/keep-good-going-sand.svg", mime: "image/svg+xml", purpose: "The tagline in sand (orange envelope)." },
  { key: "awards", path: "/brand/templates/signature-awards.png", mime: "image/png", purpose: "Awards and partners row for email signatures." },
  { key: "alhHorizontal", path: "/brand/templates/alh-horizontal.svg", mime: "image/svg+xml", purpose: "Corporate horizontal mark (tree and wordmark), traced from the designer PDF; business card front and envelope." },
  { key: "wordmark", path: "/brand/templates/card-wordmark.svg", mime: "image/svg+xml", purpose: "AUTUMN LAKE HEALTHCARE wordmark from the Corporate business card back." },
  { key: "leaves", path: "/brand/templates/card-leaves.svg", mime: "image/svg+xml", purpose: "Leaves pattern on the business card back." },
  { key: "envelopeTree", path: "/brand/templates/envelope-tree.svg", mime: "image/svg+xml", purpose: "Tree in the bottom-right corner of the sand envelope." },
  { key: "corporateStacked", path: "/brand/logo-stacked.png", mime: "image/png", purpose: "Corporate stacked two-colour logo; the email signature's fallback when Branding has no Corporate file." },
  { key: "corporateHorizontal", path: "/brand/logo-horizontal.png", mime: "image/png", purpose: "Corporate horizontal two-colour logo (ALMDAM's own pages)." },
  { key: "corporateHorizontalLight", path: "/brand/logo-horizontal-light.png", mime: "image/png", purpose: "Corporate horizontal light logo for dark backgrounds (ALMDAM's header)." },
];

/** Figtree files ALMDAM ships (OFL). Paths are under public/ but behind sign-in: `.woff2` is not skipped by proxy.ts. */
export const FIGTREE_FILES: readonly { weight: 300 | 400 | 500 | 600; path: string }[] = [
  { weight: 300, path: "/brand/fonts/figtree-300.woff2" },
  { weight: 400, path: "/brand/fonts/figtree-400.woff2" },
  { weight: 500, path: "/brand/fonts/figtree-500.woff2" },
  { weight: 600, path: "/brand/fonts/figtree-600.woff2" },
];

export const FONT_INFO = {
  figtree: {
    family: "Figtree",
    role: "Stand-in for Proxima Nova: the template preview and every PDF and PNG ALMDAM makes today.",
    licence: "SIL Open Font License 1.1",
    licence_file: "/brand/fonts/Figtree-OFL.txt",
    format: "woff2",
    weights: FIGTREE_FILES.map((file) => ({ weight: file.weight, path: file.path })),
    publicly_fetchable: false,
    how_to_get_it:
      "ALMDAM serves these files to signed-in staff only. Figtree is open source: ship your own copy (for example from Google Fonts) rather than fetching ALMDAM's.",
  },
  proxima_nova: {
    family: "Proxima Nova",
    role: "The design typeface (Light, Regular, Medium, Semibold) on every Autumn Lake template.",
    available: false,
    why:
      "Not in ALMDAM: the Brand Refresh download had no font files, and the Adobe Fonts desktop licence does not cover embedding in server-made PDFs. Do not assume it is available; use Figtree until Marketing confirms a licence that allows embedding.",
  },
  keep_good_going: {
    family: null,
    role: "The \"Keep good going.\" script is vector art (see /templates), not a font.",
    available: false,
  },
} as const;

export const PORTAL_LINK_NOTE =
  "Logo URLs are signed /api/media links that work for 10 minutes (less when the logo or its photo release expires within the next 20 minutes; see urls_expire_at) and stop at once if the logo is restricted, expires, or is no longer approved. Fetch them soon after the answer (or ask again); do not store them.";
