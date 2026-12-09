import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { gatewayCredentialsPresent, readGatewayStatus } from "@/lib/ai-gateway";
import { describeGatewayStatus } from "@/lib/ai-settings";
import { describeMediaHealth } from "@/lib/media-health-rules";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { getAiRoleLimits, listAiOverrides } from "@/lib/ai-connector-settings";
import { countLiveConnections, listAllLiveConnections } from "@/lib/ai-connections";
import { roleSwitchViews, usageDisplays } from "@/lib/ai-connection-view";
import { countConnectionSwitchesOff } from "@/lib/ai-tool-switches";
import { AiConnectorPanel } from "../AiConnectorPanel";
import { disconnectEveryoneAction } from "../ai-connector-actions";
import { DisconnectEveryone } from "@/app/components/ai/DisconnectEveryone";
import { slackIsConfigured } from "@/lib/notifications";
import { settingHref } from "@/lib/settings-registry";
import { countCloudflareOriginals, countSupabaseOriginals } from "@/lib/originals-backfill";
import { cloudflareOriginalsLine } from "@/lib/r2-originals-rules";
import { r2Configured, r2Reachable } from "@/lib/r2";
import { describeMediaBackend } from "@/lib/media-backend";
import { getMediaBackendState, mediaSigningKey } from "@/lib/media-delivery";
import { OriginalsBackfillButton } from "./originals-backfill-button";
import { MediaWarmPanel } from "./MediaWarmPanel";
import { WarmNotReady, warmStatus } from "@/lib/media-warm-batch";
import { SectionSettings } from "../section-settings";
import { videoPreviewSummary } from "@/lib/video-previews";
import { describeVideoPreviews } from "@/lib/video-media-rules";

export const metadata = { title: "Settings – Integrations" };

export default async function IntegrationsSettingsPage() {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const [flags, gateway, credentials, r2Answers, supabaseOriginals, aiRoleLimits, aiOverrides, aiConnections, mediaBackend, cloudflareOriginals, liveAi] = await Promise.all([
    getFeatureFlags(),
    readGatewayStatus(),
    gatewayCredentialsPresent(),
    r2Reachable(),
    countSupabaseOriginals().catch(() => 0),
    getAiRoleLimits(),
    listAiOverrides(),
    listAllLiveConnections(),
    getMediaBackendState(),
    countCloudflareOriginals().catch(() => null),
    countLiveConnections(),
  ]);
  const videoStatus = describeVideoPreviews(await videoPreviewSummary());
  const mediaStatus = describeMediaBackend(mediaBackend);
  let warm: Awaited<ReturnType<typeof warmStatus>> = null;
  let warmUnavailable: string | null = null;
  try {
    warm = await warmStatus();
  } catch (error) {
    if (!(error instanceof WarmNotReady)) throw error;
    warmUnavailable = error.message;
  }
  const connectionIds = aiConnections.map((row) => row.id);
  const [aiUsage, aiToolsOff, aiRoleSwitches] = await Promise.all([
    usageDisplays(connectionIds),
    countConnectionSwitchesOff(connectionIds),
    roleSwitchViews(),
  ]);
  const r2Ready = r2Configured();
  const signingStatus = describeMediaHealth({ r2Configured: r2Ready, r2Reachable: r2Answers, signingKey: mediaSigningKey() !== null });
  const gatewayStatus = describeGatewayStatus({
    credentials,
    now: new Date(),
    lastSuccessAt: gateway.lastSuccessAt,
    lastErrorCode: gateway.lastErrorCode,
    lastErrorAt: gateway.lastErrorAt,
    pausedUntil: gateway.pausedUntil,
  });
  return (
    <div className="space-y-6">
      <SectionSettings
        section="integrations"
        flags={flags}
        slots={{
          "media-warm": <MediaWarmPanel initial={warm} unavailable={warmUnavailable} />,
          "ai-disconnect-everyone": (
            <DisconnectEveryone
              action={disconnectEveryoneAction}
              apps={liveAi.apps}
              keys={liveAi.keys}
            />
          ),
          "ai-connector-access": (
            <AiConnectorPanel
              enabled={aiConnectorEnabled(flags)}
              roleLimits={aiRoleLimits}
              overrides={aiOverrides}
              connections={aiConnections}
              overrideIds={Object.fromEntries(aiOverrides.map((row) => [row.user_id, row.max_level]))}
              usage={Object.fromEntries(aiUsage)}
              toolsOff={Object.fromEntries(aiToolsOff)}
              roleSwitches={aiRoleSwitches}
            />
          ),
        }}
        statusViews={{
          "r2-status": {
            state: r2Ready ? "Connected" : "Not connected. Add the R2 settings in Vercel.",
            detail: [
              cloudflareOriginalsLine(cloudflareOriginals),
              supabaseOriginals > 0
                ? `${supabaseOriginals} older ${supabaseOriginals === 1 ? "original is" : "originals are"} still in Supabase Storage.`
                : "No older originals are left in Supabase Storage.",
            ]
              .filter(Boolean)
              .join(" "),
            href: settingHref("r2_originals"),
          },
          "video-previews-status": {
            state: videoStatus.state,
            detail: videoStatus.detail,
            href: settingHref("video-previews-status"),
          },
          "media-backend-status": {
            state: mediaStatus.headline,
            detail: mediaStatus.detail,
            href: settingHref("r2_image_engine_enabled"),
          },
          "dropbox-status": {
            state: "Connected",
            href: settingHref("dropbox_import_enabled"),
          },
          "slack-status": {
            state: slackIsConfigured() ? "Connected" : "Not connected. Add the Slack webhook in Vercel.",
            href: settingHref("slack_notifications_enabled"),
          },
          "image-links-status": {
            state: signingStatus.headline,
            detail: signingStatus.detail,
            href: "/help#image-links-status",
            linkLabel: "How it works",
          },
          "ai-gateway-status": {
            state: gatewayStatus.headline,
            detail: gatewayStatus.detail,
            href: settingHref("ai-search"),
          },
        }}
      />
      {r2Ready && supabaseOriginals > 0 ? <OriginalsBackfillButton remaining={supabaseOriginals} /> : null}
    </div>
  );
}
