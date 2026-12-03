"use client";

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { LocalTime } from "@/app/components/LocalTime";
import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import { runNextAiBatch, saveAiSettings, testAiConnection } from "./ai-actions";

type AiSettings = {
  requireZdr: boolean;
  skipCoreVariants: boolean;
  visionModel: string;
  embeddingModel: string;
};

type GatewayStatusView = {
  headline: string;
  detail: string | null;
  showDashboardLink: boolean;
  at?: string | null;
  atLabel?: string | null;
};

type AiCoverage = {
  mainTotal: number;
  mainAnalyzed: number;
  mainPhiOpen: number;
  mainEmbedded: number;
  mainWaiting: number;
  mainErrors: number;
  coreTotal: number;
  coreSkipped: number;
  coreAnalyzed: number;
  coreEmbedded: number;
};

type AiRunRow = {
  id: string;
  kind: string;
  trigger: string;
  started_at: string;
  finished_at: string | null;
  analyzed: number;
  embedded: number;
  skipped: number;
  failed: number;
  error_code: string | null;
};

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <p className="text-xs text-ink-muted">{label}</p>
      <p className="text-lg font-semibold tabular-nums text-ink">{value}</p>
    </div>
  );
}

export function AiSearchPanel({
  status,
  settings,
  coverage,
  runs,
  ready,
  skipCore,
  settingKeys,
  defaultVision,
  defaultEmbedding,
  dashboardUrl,
}: {
  status: GatewayStatusView;
  settings: AiSettings;
  coverage: AiCoverage | null;
  runs: AiRunRow[];
  ready: boolean;
  skipCore: boolean;
  settingKeys: readonly string[];
  defaultVision: string;
  defaultEmbedding: string;
  dashboardUrl: string;
}) {
  const [vision, setVision] = useState(settings.visionModel);
  const [embedding, setEmbedding] = useState(settings.embeddingModel);
  const [requireZdr, setRequireZdr] = useState(settings.requireZdr);
  const [skip, setSkip] = useState(settings.skipCoreVariants);
  const embeddingChanged = embedding.trim() !== settings.embeddingModel;

  return (
    <section className="card scroll-mt-[calc(var(--header-h)+0.75rem)] overflow-hidden" id="ai-search" aria-labelledby="settings-ai">
      <div className="card-header">
        <h2 id="settings-ai" className="section-title flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-ink-muted" aria-hidden />
          AI &amp; smart search
        </h2>
      </div>
      <div className="card-section space-y-2">
        <p className="text-sm font-medium text-ink">
          {status.headline}
          {status.at ? (
            <>
              {" "}
              · {status.atLabel ?? "At"} <LocalTime value={status.at} />
            </>
          ) : null}
        </p>
        {status.detail ? <p className="text-sm text-ink-muted">{status.detail}</p> : null}
        {status.showDashboardLink ? (
          <p>
            <a href={dashboardUrl} className="text-sm text-primary-strong underline" target="_blank" rel="noreferrer">
              Open AI in Vercel
            </a>
          </p>
        ) : null}
        {ready ? null : (
          <p className="text-sm text-ink-muted">The AI tables are not in the database yet. Apply the migration, then refresh.</p>
        )}
      </div>

      <NoticeForm action={testAiConnection} className="card-section flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <SubmitButton idle="Test connection" pending="Testing…" className="btn btn-secondary" />
      </NoticeForm>

      <NoticeForm action={saveAiSettings} className="card-section space-y-4 border-t border-border">
        {settingKeys.map((key) => (
          <input key={key} type="hidden" name="ai_setting_keys" value={key} />
        ))}
        <label id="setting-ai_vision_model" className="block scroll-mt-[calc(var(--header-h)+0.75rem)] text-sm">
          <span className="font-medium text-ink">Image reading model</span>
          <input
            name="ai_vision_model"
            value={vision}
            onChange={(event) => setVision(event.target.value)}
            className="field mt-1 w-full max-w-md"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label id="setting-ai_embedding_model" className="block scroll-mt-[calc(var(--header-h)+0.75rem)] text-sm">
          <span className="font-medium text-ink">Search model</span>
          <span className="mt-0.5 block text-ink-muted">Changing this rebuilds search data. Leave it unless you are asked.</span>
          <input
            name="ai_embedding_model"
            value={embedding}
            onChange={(event) => setEmbedding(event.target.value)}
            className="field mt-1 w-full max-w-md"
            autoComplete="off"
            spellCheck={false}
          />
          {embeddingChanged ? (
            <span className="mt-1 block text-sm text-ink-muted">This model is different from the one stored now.</span>
          ) : null}
        </label>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setVision(defaultVision);
            setEmbedding(defaultEmbedding);
          }}
        >
          Reset to default
        </button>
        <label id="setting-ai_require_zdr" className="flex scroll-mt-[calc(var(--header-h)+0.75rem)] items-start gap-3 text-sm">
          <input
            type="checkbox"
            name="ai_require_zdr"
            checked={requireZdr}
            onChange={(event) => setRequireZdr(event.target.checked)}
            className="mt-0.5 h-4 w-4"
          />
          <span>
            <span className="font-medium text-ink">Don&apos;t let AI providers keep our images</span>
            <span className="mt-0.5 block text-ink-muted">
              Image analysis always uses zero data retention. This switch covers search and file text.
            </span>
          </span>
        </label>
        <label id="setting-ai_skip_core_variants" className="flex scroll-mt-[calc(var(--header-h)+0.75rem)] items-start gap-3 text-sm">
          <input
            type="checkbox"
            name="ai_skip_core_variants"
            checked={skip}
            onChange={(event) => setSkip(event.target.checked)}
            className="mt-0.5 h-4 w-4"
          />
          <span>
            <span className="font-medium text-ink">Leave brand kit files out of AI</span>
            <span className="mt-0.5 block text-ink-muted">Skip logos when building smart search.</span>
          </span>
        </label>
        <SubmitButton idle="Save AI settings" pending="Saving…" />
      </NoticeForm>

      {coverage ? (
        <div className="card-section grid gap-6 border-t border-border sm:grid-cols-2">
          <div className="space-y-3">
            <h3 className="eyebrow">Main library</h3>
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Total" value={coverage.mainTotal} />
              <Stat label="Analyzed" value={coverage.mainAnalyzed} />
              <Stat label="PHI flagged open" value={coverage.mainPhiOpen} />
              <Stat label="Embedded" value={coverage.mainEmbedded} />
              <Stat label="Queued or waiting" value={coverage.mainWaiting} />
              <Stat label="Errors" value={coverage.mainErrors} />
            </div>
          </div>
          <div className="space-y-3">
            <h3 className="eyebrow">Brand kit files</h3>
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Total" value={coverage.coreTotal} />
              {skipCore ? (
                <Stat label="Skipped" value={coverage.coreSkipped} />
              ) : (
                <>
                  <Stat label="Analyzed" value={coverage.coreAnalyzed} />
                  <Stat label="Embedded" value={coverage.coreEmbedded} />
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}

      <NoticeForm action={runNextAiBatch} className="card-section flex flex-wrap items-center gap-3 border-t border-border">
        <SubmitButton idle="Run next batch" pending="Running…" className="btn btn-secondary" disabled={!ready} />
      </NoticeForm>

      <div className="card-section border-t border-border">
        <h3 className="eyebrow mb-2">Recent runs</h3>
        {runs.length === 0 ? (
          <p className="text-sm text-ink-muted">No runs yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-wrap gap-x-3 gap-y-1 py-2">
                <span className="font-medium text-ink">{run.trigger}</span>
                <span className="text-ink-muted">{run.kind}</span>
                <span className="tabular-nums text-ink-muted">
                  {run.analyzed} analyzed · {run.embedded} embedded
                </span>
                {run.error_code ? <span className="text-ink-muted">{run.error_code}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
