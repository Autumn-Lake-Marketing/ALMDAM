"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Link2, LogIn } from "lucide-react";
import { APP_ROLES, normalizeAuthEmail, type AppRole } from "@/lib/auth-rules";
import {
  shareGateLabel,
  shareOpenSummary,
  type ShareGate,
  type ShareOpenRecord,
} from "@/lib/share-access-rules";

const field = "field mt-1 w-full";

export function ShareAccessFields({
  gate,
  onGate,
  passwordEnabled,
  loginEnabled,
  password,
  onPassword,
  emails,
  onEmails,
  minRole,
  onMinRole,
  requirePassword,
}: {
  gate: ShareGate;
  onGate: (gate: ShareGate) => void;
  passwordEnabled: boolean;
  loginEnabled: boolean;
  password: string;
  onPassword: (value: string) => void;
  emails: string[];
  onEmails: (emails: string[]) => void;
  minRole: AppRole | "";
  onMinRole: (role: AppRole | "") => void;
  requirePassword: boolean;
}) {
  const radioName = useId();
  const [showPassword, setShowPassword] = useState(false);
  const [draft, setDraft] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);

  function addEmail(raw: string) {
    const text = raw.trim().replace(/,$/, "");
    if (!text) return;
    const email = normalizeAuthEmail(text);
    if (!email) {
      setEmailError("Enter a valid email address.");
      return;
    }
    setEmailError(null);
    if (!emails.includes(email)) onEmails([...emails, email]);
    setDraft("");
  }

  const options: { gate: ShareGate; icon: typeof Link2; show: boolean }[] = [
    { gate: "link", icon: Link2, show: true },
    { gate: "password", icon: KeyRound, show: passwordEnabled },
    { gate: "login", icon: LogIn, show: loginEnabled },
  ];

  return (
    <div className="space-y-4">
      <fieldset className="text-sm">
        <legend className="field-label">Access</legend>
        <div className="mt-2 flex flex-wrap gap-4">
          {options.filter((option) => option.show).map((option) => {
            const Icon = option.icon;
            return (
              <label key={option.gate} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={radioName}
                  value={option.gate}
                  checked={gate === option.gate}
                  onChange={() => onGate(option.gate)}
                />
                <Icon className="h-4 w-4 text-ink-muted" aria-hidden />
                {shareGateLabel(option.gate)}
              </label>
            );
          })}
        </div>
      </fieldset>
      {gate === "password" ? (
        <label className="block text-sm">
          <span className="field-label">Password</span>
          <span className="mt-1 flex gap-2">
            <input
              type={showPassword ? "text" : "password"}
              name="password"
              value={password}
              required={requirePassword}
              minLength={requirePassword ? 8 : undefined}
              autoComplete="new-password"
              onChange={(event) => onPassword(event.target.value)}
              className={field}
            />
            <button type="button" className="btn btn-secondary" onClick={() => setShowPassword((current) => !current)}>
              {showPassword ? "Hide" : "Show"}
            </button>
          </span>
          <span className="mt-1 block text-ink-muted">At least 8 characters.</span>
        </label>
      ) : null}
      {gate === "login" ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-muted">
            Visitors must sign in to ALMDAM. Facility staff need an allowed email domain or an invite.
          </p>
          <div className="text-sm">
            <span className="field-label">Allowed emails (optional)</span>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {emails.map((email) => (
                <li key={email} className="badge">
                  {email}
                  <button
                    type="button"
                    className="ml-1"
                    aria-label={`Remove ${email}`}
                    onClick={() => onEmails(emails.filter((item) => item !== email))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === ",") {
                  event.preventDefault();
                  addEmail(draft);
                }
              }}
              onBlur={() => addEmail(draft)}
              placeholder="name@example.com"
              className={field}
              aria-label="Add an allowed email"
            />
            {emailError ? (
              <p role="alert" className="mt-1 text-sm text-danger">
                {emailError}
              </p>
            ) : (
              <span className="mt-1 block text-ink-muted">Press Enter to add an email. Leave empty to allow any signed-in user.</span>
            )}
          </div>
          <label className="block text-sm">
            <span className="field-label">Minimum role (optional)</span>
            <select
              className={field}
              value={minRole}
              onChange={(event) => onMinRole(event.target.value as AppRole | "")}
            >
              <option value="">Any role</option>
              {APP_ROLES.map((role) => (
                <option key={role} value={role}>
                  {role[0].toUpperCase() + role.slice(1)} and above
                </option>
              ))}
            </select>
            <span className="mt-1 block text-ink-muted">
              If you set both emails and a role, a visitor needs only one of them.
            </span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

export function ShareOpenLine({
  count,
  recent,
}: {
  count: number;
  recent: readonly ShareOpenRecord[];
}) {
  const last = recent[0];
  const summary = shareOpenSummary({
    count,
    lastOpenedAt: last?.opened_at ?? null,
    lastViewerEmail: last?.viewer_email ?? null,
    formatWhen: (iso) => {
      const date = new Date(iso);
      return Number.isNaN(date.getTime()) ? iso.slice(0, 16) : date.toLocaleString();
    },
  });
  if (!summary) return null;
  return (
    <details className="text-xs text-ink-muted">
      <summary className="cursor-pointer">{summary}</summary>
      {recent.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {recent.map((open, index) => (
            <li key={`${open.opened_at}:${index}`}>
              {new Date(open.opened_at).toLocaleString()} · {open.viewer_email?.trim() || "anonymous"}
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}

export function ShareLinkEditor({
  endpoint,
  linkId,
  gate,
  hasPassword,
  allowedEmails,
  allowedMinRole,
  passwordEnabled,
  loginEnabled,
}: {
  endpoint: string;
  linkId: string;
  gate: ShareGate;
  hasPassword: boolean;
  allowedEmails: string[];
  allowedMinRole: AppRole | null;
  passwordEnabled: boolean;
  loginEnabled: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const source = `${gate}\0${allowedMinRole ?? ""}\0${allowedEmails.join("\0")}`;
  const [draft, setDraft] = useState<{
    source: string;
    gate: ShareGate;
    emails: string[];
    minRole: AppRole | "";
  } | null>(null);
  const editing = draft?.source === source ? draft : null;
  const nextGate = editing?.gate ?? gate;
  const emails = editing?.emails ?? allowedEmails;
  const minRole = editing?.minRole ?? (allowedMinRole ?? "");

  function updateDraft(patch: { gate?: ShareGate; emails?: string[]; minRole?: AppRole | "" }) {
    setDraft({
      source,
      gate: patch.gate ?? nextGate,
      emails: patch.emails ?? emails,
      minRole: patch.minRole ?? minRole,
    });
  }

  async function send(body: Record<string, unknown>, key: string) {
    setError(null);
    setPending(key);
    const res = await fetch(endpoint, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: linkId, ...body }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; password?: string };
    setPending(null);
    if (!res.ok) {
      setError(data.error ?? "Could not update this link.");
      return;
    }
    if (typeof data.password === "string") setRevealed(data.password);
    setPassword("");
    router.refresh();
  }

  return (
    <div className="space-y-3 text-sm">
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      {gate === "password" && passwordEnabled ? (
        <div className="flex flex-wrap gap-1.5">
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void send({ password_action: "set", password }, "set");
            }}
          >
            <input
              type={showPassword ? "text" : "password"}
              value={password}
              minLength={8}
              required
              autoComplete="new-password"
              aria-label="New password"
              onChange={(event) => setPassword(event.target.value)}
              className="field w-40"
            />
            <button type="button" className="btn btn-secondary btn-xs" onClick={() => setShowPassword((current) => !current)}>
              {showPassword ? "Hide" : "Show"}
            </button>
            <button type="submit" className="btn btn-secondary btn-xs" disabled={pending === "set"}>
              Change password
            </button>
          </form>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            disabled={pending === "reset"}
            onClick={() => void send({ password_action: "reset" }, "reset")}
          >
            Reset (generate)
          </button>
        </div>
      ) : null}
      {revealed ? (
        <p className="rounded border border-border bg-subtle px-2 py-1.5">
          New password: <code className="font-mono">{revealed}</code>
          <button
            type="button"
            className="btn btn-secondary btn-xs ml-2"
            onClick={() => {
              void navigator.clipboard.writeText(revealed);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
          <span className="mt-1 block text-xs text-ink-muted">Shown once. Changing the password signs existing browsers out of this link.</span>
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer text-ink-muted">Edit access</summary>
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void send(
              {
                viewer_access: nextGate,
                password: nextGate === "password" ? password : null,
                allowed_emails: emails,
                allowed_min_role: minRole || null,
              },
              "access",
            );
          }}
        >
          <ShareAccessFields
            gate={nextGate}
            onGate={(value) => updateDraft({ gate: value })}
            passwordEnabled={passwordEnabled}
            loginEnabled={loginEnabled}
            password={password}
            onPassword={setPassword}
            emails={emails}
            onEmails={(value) => updateDraft({ emails: value })}
            minRole={minRole}
            onMinRole={(value) => updateDraft({ minRole: value })}
            requirePassword={nextGate === "password" && !hasPassword}
          />
          <button type="submit" className="btn btn-secondary btn-xs" disabled={pending === "access"}>
            Save access
          </button>
        </form>
      </details>
    </div>
  );
}

export function ShareGateBadge({
  gate,
  paused,
}: {
  gate: ShareGate;
  paused: boolean;
}) {
  const Icon = gate === "password" ? KeyRound : gate === "login" ? LogIn : Link2;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center gap-1.5">
        <Icon className="h-4 w-4 text-ink-muted" aria-hidden />
        {shareGateLabel(gate)}
      </span>
      {paused ? <span className="badge">Paused — mode turned off</span> : null}
    </span>
  );
}
