/**
 * Settings → Integrations → "Image links": whether ALMDAM can make and sign pictures. Pure.
 * Replaces the old Cloudinary signing probe (Cloudinary removal, Nov 2026).
 */

export type MediaHealth = {
  r2Configured: boolean;
  r2Reachable: boolean;
  signingKey: boolean;
};

export function describeMediaHealth(health: MediaHealth): { headline: string; detail: string } {
  if (!health.r2Configured) {
    return { headline: "Not working: Cloudflare R2 is not set up", detail: "Add the R2 settings in Vercel. Without them there are no pictures and no uploads." };
  }
  if (!health.r2Reachable) {
    return {
      headline: "Not working: Cloudflare R2 did not answer",
      detail: "ALMDAM could not reach the R2 bucket just now. Pictures and uploads may fail; check the R2 keys in Vercel and Cloudflare's status page.",
    };
  }
  if (!health.signingKey) {
    return {
      headline: "Not working: picture links cannot be signed",
      detail: "Set CRON_SECRET (or MEDIA_SIGNING_SECRET) in Vercel. Without it the image engine cannot make links.",
    };
  }
  return {
    headline: "Working",
    detail: "Every picture and download link is made by ALMDAM's image engine from the original in Cloudflare R2 and signed, so an edited link stops working.",
  };
}
