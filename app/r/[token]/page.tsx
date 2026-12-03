import { cookies } from "next/headers";
import { connection } from "next/server";
import { LinkAccessGate } from "@/app/components/LinkAccessGate";
import { AssetRequestForm } from "@/app/components/requests/AssetRequestForm";
import { PublicMessage, PublicShell } from "@/app/components/ui/PublicShell";
import { REQUEST_LINK_GONE, REQUEST_LINKS_OFF, REQUESTS_OFF } from "@/lib/asset-request-rules";
import { getRequestLinkByToken, requestLinkIsOpen } from "@/lib/asset-requests";
import { assetRequestsEnabled, getFeatureFlags, photoReleasesEnabled, publicRequestLinksEnabled } from "@/lib/feature-flags";
import { accessCookieName, readAccessSession } from "@/lib/link-access";
import { isMissingRelation } from "@/lib/pg-errors";

export const metadata = { title: "Request an asset", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function PublicRequestPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) return <PublicMessage>{REQUESTS_OFF}</PublicMessage>;
  if (!publicRequestLinksEnabled(flags)) return <PublicMessage>{REQUEST_LINKS_OFF}</PublicMessage>;
  const { token } = await params;
  let link: Awaited<ReturnType<typeof getRequestLinkByToken>> = null;
  try {
    link = await getRequestLinkByToken(token);
  } catch (error) {
    if (isMissingRelation(error)) return <PublicMessage>{REQUESTS_OFF}</PublicMessage>;
    throw error;
  }
  if (!link || !requestLinkIsOpen(link)) return <PublicMessage>{REQUEST_LINK_GONE}</PublicMessage>;
  if (link.access_mode === "password") {
    const cookieStore = await cookies();
    const access = readAccessSession(
      { token: link.token, access_mode: "password", invite_emails: [], password_version: link.password_version },
      cookieStore.get(accessCookieName(link.token))?.value,
    );
    if (!access.granted) {
      return (
        <PublicShell width="max-w-lg">
          <div className="space-y-6">
            <h1 className="page-title">{link.name}</h1>
            <LinkAccessGate token={link.token} mode="password" endpoint={`/api/r/${link.token}/access`} />
          </div>
        </PublicShell>
      );
    }
  }
  return (
    <PublicShell width="max-w-xl">
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="page-title">{link.name}</h1>
          <p className="text-sm text-ink-muted">Tell us what you need. This page does not show the library.</p>
        </div>
        <AssetRequestForm
          mode="public"
          token={link.token}
          presetFacilityName={link.facility_name}
          releasesOn={photoReleasesEnabled(flags)}
        />
      </div>
    </PublicShell>
  );
}
