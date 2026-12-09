import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { loadAiAdminSnapshot } from "@/lib/ai-admin";
import { gatewayCredentialsPresent, readGatewayStatus } from "@/lib/ai-gateway";
import {
  AI_SETTING_KEYS,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_VISION_MODEL,
  GATEWAY_DASHBOARD_URL,
  describeGatewayStatus,
} from "@/lib/ai-settings";
import { getAiSettings } from "@/lib/ai-settings-store";
import { getFeatureFlags } from "@/lib/feature-flags";
import { AiSearchPanel } from "../AiSearchPanel";
import { SectionSettings } from "../section-settings";

export const metadata = { title: "Settings – AI & smart search" };

export default async function AiSettingsPage() {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const [flags, aiSettings, gateway, aiSnapshot, credentials] = await Promise.all([
    getFeatureFlags(),
    getAiSettings(),
    readGatewayStatus(),
    loadAiAdminSnapshot(),
    gatewayCredentialsPresent(),
  ]);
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
        section="ai"
        flags={flags}
        slots={{
          "ai-search": (
            <AiSearchPanel
              status={gatewayStatus}
              settings={aiSettings}
              coverage={aiSnapshot.coverage}
              runs={aiSnapshot.runs}
              ready={aiSnapshot.ready}
              skipCore={aiSettings.skipCoreVariants}
              settingKeys={AI_SETTING_KEYS}
              defaultVision={DEFAULT_VISION_MODEL}
              defaultEmbedding={DEFAULT_EMBEDDING_MODEL}
              dashboardUrl={GATEWAY_DASHBOARD_URL}
            />
          ),
        }}
      />
    </div>
  );
}
