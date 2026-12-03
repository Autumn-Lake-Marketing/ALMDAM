import assert from "node:assert/strict";
import test from "node:test";
import { LAST_ADMIN_ERROR, type AppRole } from "./auth-rules";
import { DEFAULT_FEATURE_FLAGS, type FeatureFlags } from "./feature-flags";
import {
  AI_CONNECTOR_OFF_WARNING,
  CORE_IMPORT_FAILURES_KEPT,
  EMPTY_CORE_IMPORT_PROGRESS,
  coreImportStalled,
  mergeCoreImportResults,
  readCoreImportProgress,
  SECRET_ENV,
  SELF_CHANGE_MESSAGE,
  OWN_ROLE_LIMIT_MESSAGE,
  collectionChangeRefusal,
  inviteRoleRefusal,
  looksSecret,
  parentFlagOff,
  parsePersonLimit,
  parseSettingValue,
  personLimitRefusal,
  planAssetDelete,
  planUserChange,
  purgeTargetSummary,
  roleLimitRefusal,
  secretStatuses,
  selfChangeRefusal,
  settingChangeEffects,
  settingsCatalog,
  writableSetting,
  type DeleteCandidate,
} from "./mcp-admin-rules";
import { settingById } from "./settings-registry";

const CALLER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function flags(patch: Partial<FeatureFlags> = {}): FeatureFlags {
  return { ...DEFAULT_FEATURE_FLAGS, ...patch };
}

function user(role: AppRole, active = true, id = OTHER, email = "pat@autumnhc.net") {
  return { id, email, role, active };
}

test("an AI app never changes the person who connected it", () => {
  assert.equal(selfChangeRefusal(CALLER, CALLER), SELF_CHANGE_MESSAGE);
  assert.equal(selfChangeRefusal(CALLER, CALLER.toUpperCase()), SELF_CHANGE_MESSAGE);
  assert.equal(selfChangeRefusal(CALLER, OTHER), null);
  assert.equal(selfChangeRefusal(CALLER, null), null);
  const cases: { label: string; role?: AppRole; active?: boolean }[] = [
    { label: "self-promotion is refused even when it changes nothing", role: "admin" },
    { label: "self-demotion", role: "viewer" },
    { label: "self-deactivation", active: false },
  ];
  for (const c of cases) {
    const out = planUserChange({
      callerUserId: CALLER,
      target: user("admin", true, CALLER),
      role: c.role,
      active: c.active,
      activeAdminCount: 5,
      guestEnabled: true,
      bootstrapEmails: [],
    });
    assert.deepEqual(out, { ok: false, reason: SELF_CHANGE_MESSAGE }, c.label);
  }
  assert.equal(
    personLimitRefusal({ callerUserId: CALLER, targetUserId: CALLER, role: "admin", choice: "none" }),
    SELF_CHANGE_MESSAGE,
  );
  assert.equal(
    personLimitRefusal({ callerUserId: CALLER, targetUserId: CALLER, role: "admin", choice: "role" }),
    SELF_CHANGE_MESSAGE,
  );
});

test("last active admin guard, the same as Settings → Users", () => {
  const cases: {
    label: string;
    target: ReturnType<typeof user>;
    role?: AppRole;
    active?: boolean;
    admins: number;
    ok: boolean;
  }[] = [
    { label: "demote the only admin", target: user("admin"), role: "approver", admins: 1, ok: false },
    { label: "deactivate the only admin", target: user("admin"), active: false, admins: 1, ok: false },
    { label: "demote one of two admins", target: user("admin"), role: "approver", admins: 2, ok: true },
    { label: "deactivate one of two admins", target: user("admin"), active: false, admins: 2, ok: true },
    { label: "promote someone to admin", target: user("viewer"), role: "admin", admins: 1, ok: true },
    { label: "deactivate an approver with one admin", target: user("approver"), active: false, admins: 1, ok: true },
    { label: "an inactive admin is not the last active one", target: user("admin", false), role: "viewer", admins: 1, ok: true },
  ];
  for (const c of cases) {
    const out = planUserChange({
      callerUserId: CALLER,
      target: c.target,
      role: c.role,
      active: c.active,
      activeAdminCount: c.admins,
      guestEnabled: true,
      bootstrapEmails: [],
    });
    assert.equal(out.ok, c.ok, c.label);
    if (!out.ok) assert.equal(out.reason, LAST_ADMIN_ERROR, c.label);
  }
});

test("role changes: Guest toggle, no-ops, and plain effects", () => {
  const base = { callerUserId: CALLER, activeAdminCount: 3, bootstrapEmails: [] as string[] };
  const guestOff = planUserChange({ ...base, target: user("viewer"), role: "guest", guestEnabled: false });
  assert.deepEqual(guestOff, { ok: false, reason: "The Guest role is turned off." });
  const stayGuest = planUserChange({ ...base, target: user("guest"), active: false, guestEnabled: false });
  assert.equal(stayGuest.ok, true, "an existing guest may stay a guest while the toggle is off");

  const same = planUserChange({ ...base, target: user("approver"), role: "approver", guestEnabled: true });
  assert.ok(same.ok && same.unchanged);

  const promote = planUserChange({ ...base, target: user("contributor"), role: "admin", guestEnabled: true });
  assert.ok(promote.ok);
  if (promote.ok) {
    assert.deepEqual(promote.changes, ["Role: Contributor → Admin"]);
    assert.match(promote.effects.join(" "), /settings, people, and roles/);
    assert.match(promote.effects.join(" "), /Everything \(Admin\)/);
  }

  const off = planUserChange({ ...base, target: user("viewer"), active: false, guestEnabled: true });
  assert.ok(off.ok);
  if (off.ok) assert.match(off.effects.join(" "), /AI app and personal key they connected stops working/);

  const bootstrap = planUserChange({
    ...base,
    bootstrapEmails: ["pat@autumnhc.net"],
    target: user("admin"),
    role: "viewer",
    guestEnabled: true,
  });
  assert.ok(bootstrap.ok);
  if (bootstrap.ok) assert.match(bootstrap.effects.join(" "), /become Admin again/);

  assert.equal(inviteRoleRefusal("guest", false), "The Guest role is turned off.");
  assert.equal(inviteRoleRefusal("guest", true), null);
  assert.equal(inviteRoleRefusal("admin", false), null);
});

test("AI limits never go above what the role can do, or touch the caller's own role", () => {
  assert.equal(parsePersonLimit("role"), "role");
  assert.equal(parsePersonLimit("review"), "review");
  assert.equal(parsePersonLimit("everything"), null);
  const people: { role: AppRole; choice: "none" | "read" | "contribute" | "review" | "admin" | "role"; ok: boolean }[] = [
    { role: "viewer", choice: "read", ok: true },
    { role: "viewer", choice: "contribute", ok: false },
    { role: "contributor", choice: "review", ok: false },
    { role: "approver", choice: "review", ok: true },
    { role: "approver", choice: "admin", ok: false },
    { role: "admin", choice: "admin", ok: true },
    { role: "guest", choice: "read", ok: false },
    { role: "guest", choice: "none", ok: true },
    { role: "guest", choice: "role", ok: true },
  ];
  for (const p of people) {
    const out = personLimitRefusal({ callerUserId: CALLER, targetUserId: OTHER, role: p.role, choice: p.choice });
    assert.equal(out === null, p.ok, `${p.role} → ${p.choice}`);
  }

  const roles: { caller: AppRole; role: string; limit: unknown; ok: boolean }[] = [
    { caller: "admin", role: "viewer", limit: "read", ok: true },
    { caller: "admin", role: "viewer", limit: "contribute", ok: false },
    { caller: "admin", role: "contributor", limit: "review", ok: false },
    { caller: "admin", role: "approver", limit: "review", ok: true },
    { caller: "admin", role: "approver", limit: "none", ok: true },
    { caller: "admin", role: "guest", limit: "read", ok: false },
    { caller: "admin", role: "admin", limit: "review", ok: false },
    { caller: "admin", role: "approver", limit: "everything", ok: false },
  ];
  for (const r of roles) {
    const out = roleLimitRefusal({ callerRole: r.caller, role: r.role, limit: r.limit });
    assert.equal(out === null, r.ok, `${r.role} → ${String(r.limit)}`);
  }
  assert.equal(roleLimitRefusal({ callerRole: "admin", role: "admin", limit: "admin" }), OWN_ROLE_LIMIT_MESSAGE);
});

test("secrets only ever show as set or not set", () => {
  const env: Record<string, string> = {
    SLACK_WEBHOOK_URL: "https://hooks.slack.example/T000/B000/abcdefSECRET",
    CLOUDINARY_API_SECRET: "cloudinary-secret-value",
    CRON_SECRET: "cron-secret-value",
    R2_ACCESS_KEY_ID: "r2-key",
    R2_SECRET_ACCESS_KEY: "r2-secret",
    R2_ENDPOINT: "https://r2.example",
    // R2_BUCKET missing: R2 is "not set" as a whole.
    DROPBOX_ACCESS_TOKEN: "   ",
  };
  const statuses = secretStatuses(env);
  assert.equal(statuses.length, SECRET_ENV.length);
  const byName = Object.fromEntries(statuses.map((row) => [row.name, row.status]));
  assert.equal(byName["Slack webhook"], "set");
  assert.equal(byName["Cloudinary API secret"], "set");
  assert.equal(byName["Cron secret"], "set");
  assert.equal(byName["Cloudflare R2 keys"], "not set");
  assert.equal(byName["Dropbox server token"], "not set");
  const text = JSON.stringify(statuses);
  for (const value of Object.values(env)) {
    if (value.trim()) assert.ok(!text.includes(value), "no secret value leaks into the result");
  }
  for (const key of Object.keys(env)) assert.ok(!text.includes(key), "variable names are not echoed either");
});

test("which settings an AI app may change", () => {
  const cases: { key: string; ok: boolean; kind?: string; reason?: RegExp }[] = [
    { key: "share_links_enabled", ok: true, kind: "flag" },
    { key: "ai_connector_enabled", ok: true, kind: "flag" },
    { key: "asset_expiry_bypass_role", ok: true, kind: "expiry_bypass_role" },
    { key: "ai_require_zdr", ok: true, kind: "ai_boolean" },
    { key: "ai_vision_model", ok: true, kind: "ai_model" },
    { key: "asana_request_tasks_enabled", ok: false, reason: /No setting/ },
    { key: "ai_max_level_viewer", ok: false, reason: /set_ai_role_limit/ },
    { key: "SLACK_WEBHOOK_URL", ok: false, reason: /Secrets and keys/ },
    { key: "slack_webhook_url", ok: false, reason: /Secrets and keys/ },
    { key: "cloudinary_api_secret", ok: false, reason: /Secrets and keys/ },
    { key: "cron_token", ok: false, reason: /Secrets and keys/ },
    { key: "users", ok: false, reason: /change_user_role/ },
    { key: "download-presets", ok: false, reason: /Settings, Library/ },
    { key: "slack-status", ok: false },
    { key: "nope", ok: false, reason: /No setting/ },
    { key: "", ok: false },
  ];
  for (const c of cases) {
    const out = writableSetting(c.key);
    assert.equal(out.ok, c.ok, c.key);
    if (out.ok && c.kind) assert.equal(out.kind, c.kind, c.key);
    if (!out.ok && c.reason) assert.match(out.reason, c.reason, c.key);
  }
  assert.equal(looksSecret("ai_vision_model"), false);
  assert.equal(looksSecret("dropbox_access_token"), true);
  assert.equal(writableSetting("share_link_password_enabled").ok, true, "a registry switch named after passwords is a setting, not a secret");
  assert.equal(writableSetting("cron_secret").ok, false);
});

test("setting values are read strictly", () => {
  assert.deepEqual(parseSettingValue("flag", true), { ok: true, value: true });
  assert.deepEqual(parseSettingValue("flag", "off"), { ok: true, value: false });
  assert.equal(parseSettingValue("flag", "maybe").ok, false);
  assert.deepEqual(parseSettingValue("expiry_bypass_role", "Admin"), { ok: true, value: "admin" });
  assert.equal(parseSettingValue("expiry_bypass_role", "guest").ok, false);
  assert.deepEqual(parseSettingValue("ai_model", "anthropic/claude-haiku-5.5"), { ok: true, value: "anthropic/claude-haiku-5.5" });
  assert.equal(parseSettingValue("ai_model", "not a model").ok, false);
  assert.equal(parseSettingValue("ai_boolean", 1).ok, false);
});

test("child switches are locked while the parent is off", () => {
  const child = settingById("share_link_password_enabled");
  assert.ok(child);
  assert.equal(parentFlagOff(child, flags()), null);
  assert.equal(parentFlagOff(child, flags({ share_links_enabled: false }))?.id, "share_links_enabled");
  const top = settingById("share_links_enabled");
  assert.ok(top);
  assert.equal(parentFlagOff(top, flags({ share_links_enabled: false })), null);
});

test("turning AI apps off warns that it cuts off this connection", () => {
  const entry = settingById("ai_connector_enabled");
  assert.ok(entry);
  const off = settingChangeEffects(entry, "flag", false);
  assert.equal(off[0], AI_CONNECTOR_OFF_WARNING);
  assert.match(off[0], /including this one/);
  const on = settingChangeEffects(entry, "flag", true);
  assert.ok(!on.includes(AI_CONNECTOR_OFF_WARNING));
  const shares = settingById("share_links_enabled");
  assert.ok(shares);
  assert.match(settingChangeEffects(shares, "flag", false).join(" "), /locked until it is on again/);
});

test("the settings catalog groups like Settings and never holds a secret", () => {
  const groups = settingsCatalog({
    flags: flags({ share_links_enabled: false }),
    values: { asset_expiry_bypass_role: "approver", ai_vision_model: "anthropic/claude-haiku-5.5", ai_require_zdr: true },
    defaults: { asset_expiry_bypass_role: "approver" },
  });
  assert.deepEqual(
    groups.map((group) => group.section),
    ["General", "Users & access", "Library", "Sharing", "Notifications", "AI & smart search", "Compliance", "Integrations", "Requests"],
  );
  const rows = groups.flatMap((group) => group.settings);
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.equal(byKey.share_links_enabled.value, "off");
  assert.equal(byKey.share_link_password_enabled.locked_because, "Share links is off.".replace("Share links", settingById("share_links_enabled")?.label ?? ""));
  assert.equal(byKey.share_link_password_enabled.changeable_by_ai, false);
  assert.equal(byKey.asset_expiry_bypass_role.value, "Approver");
  assert.equal(byKey.ai_connector_enabled.value, "off");
  assert.equal(byKey.asana_request_tasks_enabled, undefined, "hidden stubs are left out");
  const envNames = new Set(SECRET_ENV.flatMap((row) => row.env.map((name) => name.toLowerCase())));
  for (const row of rows) assert.equal(envNames.has(row.key.toLowerCase()), false, row.key);
  const users = groups.find((group) => group.section === "Users & access");
  assert.ok(users?.panels.some((panel) => /invite_user/.test(panel.how)));
});

function candidate(patch: Partial<DeleteCandidate> = {}): DeleteCandidate {
  return {
    status: "approved",
    keepRejected: false,
    purgedAt: null,
    uploadedBy: "pat@autumnhc.net",
    coreKitName: null,
    files: [
      { cloudinaryPublicId: "asset-library/bayside/a1", mimeType: "image/jpeg", originalStorage: null, originalPath: null },
    ],
    ...patch,
  };
}

test("delete plan: the same stored copies the rejected-file cleanup removes", () => {
  const cases: { label: string; file: DeleteCandidate; ok: boolean; status?: string; targets?: string[]; reason?: RegExp }[] = [
    {
      label: "approved photo with only a Cloudinary copy: archived, Cloudinary is never called",
      file: candidate(),
      ok: true,
      status: "archived",
      targets: [],
    },
    {
      label: "big photo with an R2 original and two versions",
      file: candidate({
        files: [
          { cloudinaryPublicId: "asset-library/bayside/a2", mimeType: "image/jpeg", originalStorage: "r2", originalPath: "originals/x/1" },
          { cloudinaryPublicId: "asset-library/bayside/a2", mimeType: "image/jpeg", originalStorage: "r2", originalPath: "originals/x/1" },
          { cloudinaryPublicId: "asset-library/bayside/a1", mimeType: "image/jpeg", originalStorage: "supabase", originalPath: "orig/old.jpg" },
        ],
      }),
      ok: true,
      status: "archived",
      targets: ["r2:originals/x/1", "supabase:orig/old.jpg"],
    },
    {
      label: "storage-only video: no Cloudinary copy, R2 original only",
      file: candidate({ files: [{ cloudinaryPublicId: "storage-only/abc", mimeType: "video/mp4", originalStorage: "r2", originalPath: "originals/v/1" }] }),
      ok: true,
      status: "archived",
      targets: ["r2:originals/v/1"],
    },
    {
      label: "an old row with a path and no store is a Supabase original",
      file: candidate({ files: [{ cloudinaryPublicId: "asset-library/x/p", mimeType: "application/pdf", originalStorage: null, originalPath: "orig/p.pdf" }] }),
      ok: true,
      status: "archived",
      targets: ["supabase:orig/p.pdf"],
    },
    { label: "rejected stays rejected", file: candidate({ status: "rejected" }), ok: true, status: "rejected" },
    { label: "kept rejected file is left alone", file: candidate({ status: "rejected", keepRejected: true }), ok: false, reason: /chose to keep/ },
    { label: "keep only counts while rejected", file: candidate({ status: "approved", keepRejected: true }), ok: true, status: "archived" },
    { label: "already deleted", file: candidate({ purgedAt: "2026-10-01T00:00:00Z" }), ok: false, reason: /already deleted/ },
    { label: "Core kit file", file: candidate({ coreKitName: "Corporate · Stacked" }), ok: false, reason: /Core kit/ },
    { label: "Core import file", file: candidate({ uploadedBy: "core-folder-import" }), ok: false, reason: /Core folder import/ },
    {
      label: "unknown store: nothing is deleted",
      file: candidate({ files: [{ cloudinaryPublicId: "a", mimeType: "image/png", originalStorage: "s3", originalPath: "x" }] }),
      ok: false,
      reason: /cannot delete from/,
    },
  ];
  for (const c of cases) {
    const plan = planAssetDelete(c.file);
    assert.equal(plan.ok, c.ok, c.label);
    if (plan.ok) {
      if (c.status) assert.equal(plan.nextStatus, c.status, c.label);
      if (c.targets) {
        assert.deepEqual(
          plan.targets.map((t) => (t.kind === "r2" ? `r2:${t.key}` : `supabase:${t.path}`)),
          c.targets,
          c.label,
        );
      }
    } else if (c.reason) {
      assert.match(plan.reason, c.reason, c.label);
    }
  }
});

test("delete previews count copies by place, without keys or paths", () => {
  const summary = purgeTargetSummary([
    { kind: "r2", key: "originals/secret-key" },
    { kind: "r2", key: "originals/other-key" },
    { kind: "supabase", path: "orig/old.jpg" },
  ]);
  assert.deepEqual(summary, ["2 in Cloudflare R2 (original and every size made from it)", "1 in Supabase Storage (original)"]);
  assert.ok(!summary.join(" ").includes("originals/"));
});

test("request deliveries and archived collections", () => {
  assert.match(collectionChangeRefusal({ request_id: OTHER }) ?? "", /request/);
  assert.match(collectionChangeRefusal({ request_id: OTHER }, { allowArchived: true }) ?? "", /request/);
  assert.match(collectionChangeRefusal({ request_id: null, archived_at: "2026-10-01" }) ?? "", /archived/);
  assert.equal(collectionChangeRefusal({ request_id: null, archived_at: "2026-10-01" }, { allowArchived: true }), null);
  assert.equal(collectionChangeRefusal({ request_id: null, archived_at: null }), null);
});

test("Core import progress adds up chunk results and keeps the first failures", () => {
  let progress = EMPTY_CORE_IMPORT_PROGRESS;
  progress = mergeCoreImportResults(progress, [
    { relPath: "Corporate/a.svg", status: "uploaded", detail: "Added." },
    { relPath: "Corporate/b.png", status: "attached", detail: "Added to the kit." },
    { relPath: "Corporate/c.png", status: "failed", detail: "Dropbox said no." },
  ]);
  progress = mergeCoreImportResults(progress, [{ relPath: "Corporate/d.png", status: "duplicate", detail: "Already in a Core kit." }]);
  assert.deepEqual(progress, {
    uploaded: 1,
    attached: 1,
    duplicate: 1,
    failed: 1,
    failures: [{ file: "Corporate/c.png", reason: "Dropbox said no." }],
  });
  assert.deepEqual(EMPTY_CORE_IMPORT_PROGRESS.failures, [], "merging never changes the starting value");
  const many = mergeCoreImportResults(
    EMPTY_CORE_IMPORT_PROGRESS,
    Array.from({ length: 30 }, (_, i) => ({ relPath: `f${i}`, status: "failed" as const, detail: "x" })),
  );
  assert.equal(many.failed, 30);
  assert.equal(many.failures.length, CORE_IMPORT_FAILURES_KEPT);
  assert.deepEqual(readCoreImportProgress(JSON.parse(JSON.stringify(progress))), progress);
  assert.deepEqual(readCoreImportProgress(null), EMPTY_CORE_IMPORT_PROGRESS);
  assert.deepEqual(readCoreImportProgress({ uploaded: -3, failures: [{ file: 1 }] }), EMPTY_CORE_IMPORT_PROGRESS);
  const now = Date.UTC(2026, 9, 14, 12);
  assert.equal(coreImportStalled({ status: "running", lease_until: new Date(now + 1000) }, now), false);
  assert.equal(coreImportStalled({ status: "running", lease_until: new Date(now - 1000) }, now), true);
  assert.equal(coreImportStalled({ status: "queued", lease_until: null }, now), true);
  assert.equal(coreImportStalled({ status: "done", lease_until: null }, now), false);
});
