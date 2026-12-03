import Link from "next/link";
import { connection } from "next/server";
import { Bot, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { requireRole, requestOrigin } from "@/lib/auth";
import { getAiClient } from "@/lib/ai-connections";
import { getAiOverride, getAiRoleLimits } from "@/lib/ai-connector-settings";
import { AI_LEVELS, grantableLevels, levelsFromScope, personLimit, personCeiling } from "@/lib/ai-levels";
import { AI_APPS_CANNOT_CONNECT, AI_LEVEL_PLAIN, AI_LEVEL_SHORT_SAYS, levelChoiceNote, plainLimitLabel } from "@/lib/ai-apps-page-rules";
import {
  checkAuthorizeRequest,
  readAuthorizeParams,
  redirectHostLabel,
  redirectWithParams,
  type AuthorizeParams,
} from "@/lib/ai-oauth-rules";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { decideConnect } from "./actions";

export const metadata = { title: "Connect an AI app" };

function HiddenParams({ params }: { params: AuthorizeParams }) {
  return (
    <>
      {Object.entries(params).map(([key, value]) =>
        value ? <input key={key} type="hidden" name={key} value={value} /> : null,
      )}
    </>
  );
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title="Connect an AI app" />
      <section className="card card-section space-y-2">
        <h2 className="section-title">{title}</h2>
        <div className="text-sm text-ink-muted">{children}</div>
      </section>
    </div>
  );
}

/**
 * OAuth consent screen (the authorization endpoint). An AI app sends the person here; they sign
 * in the normal way (proxy.ts sends signed-out visitors to /login and back), then choose what
 * the app may do. They can only choose levels their role and the admin limits allow, and only
 * levels that have tools today. Allow and Don't allow are handled by `decideConnect`, which runs
 * every check again. The words are plain (levels by their plain names from
 * lib/ai-apps-page-rules.ts); technical details of a bad request are folded away.
 */
export default async function ConnectPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const params = readAuthorizeParams({
    get: (key) => {
      const value = sp[key];
      return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
    },
  });
  const [origin, flags] = await Promise.all([requestOrigin(), getFeatureFlags()]);

  if (!aiConnectorEnabled(flags)) {
    return (
      <Message title="AI apps are turned off right now">
        <p>
          An admin has turned AI apps off for ALMDAM, so you can’t connect an app at the moment. Try again from your AI app
          once they are back on.
        </p>
        <p className="mt-2">Apps you already connected are kept and start working again when AI apps are turned back on.</p>
      </Message>
    );
  }

  const client = await getAiClient(params.client_id);
  const check = checkAuthorizeRequest(params, client, origin);
  if (check.kind === "fatal" || !client) {
    return (
      <Message title="This app’s request didn’t work">
        <p>{check.kind === "fatal" ? check.message : "Try connecting again from your AI app."}</p>
        <p className="mt-2">
          Need the steps?{" "}
          <Link href="/account/ai#ai-setup" className="link">
            See how to connect an app
          </Link>
          .
        </p>
      </Message>
    );
  }
  if (check.kind === "redirect_error") {
    // Shown, not redirected automatically: the redirect URI belongs to an app anyone can register.
    const back = redirectWithParams(check.redirectUri, {
      error: check.error,
      error_description: check.description,
      state: params.state,
    });
    return (
      <Message title="This app’s request didn’t work">
        <p>The app asked in a way ALMDAM doesn’t accept. Try connecting again from your AI app.</p>
        <details className="mt-2">
          <summary className="cursor-pointer">For technical users</summary>
          <p className="mt-1">{check.description}</p>
        </details>
        <p className="mt-3">
          <a href={back} className="btn btn-secondary btn-sm" rel="noreferrer">
            Go back to {redirectHostLabel(check.redirectUri)}
          </a>
        </p>
      </Message>
    );
  }

  const [roleLimits, override] = await Promise.all([getAiRoleLimits(), getAiOverride(user.id)]);
  const limit = personLimit({ role: user.role, roleLimits, override, capabilities: user.capabilities });
  const grantable = grantableLevels(limit);
  const requested = levelsFromScope(params.scope);
  const ceiling = personCeiling(user.role, user.capabilities);

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader title="Connect an AI app" />
      <section className="card overflow-hidden">
        <div className="card-section space-y-1">
          <p className="flex items-start gap-2 text-ink">
            <Bot className="mt-0.5 h-5 w-5 shrink-0 text-ink-muted" aria-hidden />
            <span>
              <strong>{client.client_name}</strong> wants to use ALMDAM as you ({user.email}).
            </span>
          </p>
          <p className="field-hint">
            Then you go back to <strong>{redirectHostLabel(check.redirectUri)}</strong>. Only allow an app you are connecting
            right now.
          </p>
        </div>

        {grantable.length === 0 ? (
          <form action={decideConnect} className="card-section space-y-3 border-t border-border">
            <HiddenParams params={params} />
            <p className="text-sm text-ink">{AI_APPS_CANNOT_CONNECT}</p>
            <button type="submit" name="decision" value="deny" className="btn btn-secondary">
              Go back to the app
            </button>
          </form>
        ) : (
          <form action={decideConnect} className="card-section space-y-4 border-t border-border">
            <HiddenParams params={params} />
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium text-ink">What may it do?</legend>
              <p className="field-hint">Most people only need “Look and download”. Each choice includes the ones above it.</p>
              {AI_LEVELS.map((level) => {
                const reason = levelChoiceNote(level, { grantable, ceiling });
                const always = level === "read";
                return (
                  <label
                    key={level}
                    className={`flex items-start gap-3 rounded-lg border border-border px-3 py-2 text-sm ${reason ? "opacity-60" : ""}`}
                  >
                    {always ? <input type="hidden" name="level" value="read" /> : null}
                    <input
                      type="checkbox"
                      name={always ? undefined : "level"}
                      value={level}
                      className="mt-0.5"
                      // Admin is never ticked for the person: they choose it on purpose.
                      defaultChecked={always || (!reason && level !== "admin" && requested.includes(level))}
                      disabled={always || Boolean(reason)}
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 font-medium text-ink">
                        {AI_LEVEL_PLAIN[level].name}
                        {always ? <span className="badge">Always included</span> : null}
                        {reason ? <span className="badge">{reason}</span> : null}
                      </span>
                      <span className="block text-ink-muted">{AI_LEVEL_SHORT_SAYS[level]}</span>
                      {level === "admin" && !reason ? (
                        <span className="block text-ink-muted">Never ticked for you. It can’t change your own role or AI apps.</span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            <p className="flex gap-2 text-sm text-ink-muted">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              It only sees what you can see, never does more than you can, and you can disconnect it any time.
            </p>
            <details className="text-sm text-ink-muted">
              <summary className="cursor-pointer font-medium">More info</summary>
              <ul className="mt-2 space-y-1">
                <li>The most you can allow is: {plainLimitLabel(limit)}.</li>
                <li>{AI_LEVEL_PLAIN.read.says}</li>
                <li>Download links it makes stop working after 10 minutes. It never sees the names on photo releases.</li>
                <li>
                  On{" "}
                  <Link href="/account/ai" className="link">
                    AI apps
                  </Link>{" "}
                  (Account, then AI apps) you can see what it did, turn single things off, or disconnect it. Admins see
                  everything it does in Activity, marked as done by an AI app.
                </li>
                <li>
                  <Link href="/account/ai#ai-setup" className="link" target="_blank" rel="noreferrer">
                    Setup steps for each app
                  </Link>{" "}
                  (opens in a new tab).
                </li>
              </ul>
            </details>
            <div className="flex flex-wrap gap-2">
              <button type="submit" name="decision" value="allow" className="btn btn-primary">
                Allow
              </button>
              <button type="submit" name="decision" value="deny" className="btn btn-secondary">
                Don’t allow
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
