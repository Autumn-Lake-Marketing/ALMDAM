"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  Bell,
  Bot,
  Download,
  Images,
  KeyRound,
  Plug,
  Settings,
  Share2,
  ShieldCheck,
  Sparkles,
  Users,
  Inbox,
  Search,
  type LucideIcon,
} from "lucide-react";
import { AiSetupGuides } from "@/app/components/ai/AiSetupGuides";
import {
  AI_SETUP_GUIDES,
  HELP_ARTICLES,
  HELP_SECTIONS,
  type AiSetupGuide,
  type HelpArticle,
  type HelpSectionId,
} from "@/lib/help-content";

const ROLES: { role: string; can: string; adminOnly?: boolean }[] = [
  { role: "Guest", can: "Browse the library. Every image is watermarked. No downloads." },
  { role: "Viewer", can: "Browse and download approved files." },
  { role: "Contributor", can: "Also upload files and save personal download sizes." },
  { role: "Approver", can: "Also review files, share collections, and manage upload links." },
  { role: "Admin", can: "Also settings, reports, people, and this guide.", adminOnly: true },
];

const SECTION_ICON: Record<HelpSectionId, LucideIcon> = {
  general: Settings,
  users: Users,
  library: Images,
  sharing: Share2,
  requests: Inbox,
  notifications: Bell,
  ai: Sparkles,
  compliance: ShieldCheck,
  integrations: Plug,
  downloads: Download,
  roles: KeyRound,
};

const TINTS = [
  {
    border: "border-l-accent",
    band: "bg-primary-tint",
    dot: "bg-accent",
    icon: "text-primary-strong",
  },
  {
    border: "border-l-ink-faint",
    band: "bg-secondary-tint",
    dot: "bg-ink-muted",
    icon: "text-ink-muted",
  },
  {
    border: "border-l-status-approved-ring",
    band: "bg-status-approved-bg",
    dot: "bg-status-approved-ring",
    icon: "text-status-approved-fg",
  },
  {
    border: "border-l-status-pending-ring",
    band: "bg-status-pending-bg",
    dot: "bg-status-pending-ring",
    icon: "text-status-pending-fg",
  },
  {
    border: "border-l-status-restricted-ring",
    band: "bg-status-restricted-bg",
    dot: "bg-status-restricted-ring",
    icon: "text-status-restricted-fg",
  },
] as const;

function tintFor(sectionId: string) {
  const index = HELP_SECTIONS.findIndex((section) => section.id === sectionId);
  return TINTS[(index < 0 ? 0 : index) % TINTS.length];
}

function matches(article: HelpArticle, query: string): boolean {
  if (!query) return true;
  const hay = [article.title, article.popover, article.what, article.when, article.off ?? "", article.example]
    .join(" ")
    .toLowerCase();
  return query.split(/\s+/).every((word) => hay.includes(word));
}

function setupMatches(guide: AiSetupGuide, query: string): boolean {
  if (!query) return true;
  const hay = [
    "ai app apps connect setup mcp connector",
    guide.app,
    guide.how,
    ...guide.steps,
    guide.levels,
    ...guide.revoke,
    guide.note,
    guide.technical?.title ?? "",
    ...(guide.technical?.steps ?? []),
  ]
    .join(" ")
    .toLowerCase();
  return query.split(/\s+/).every((word) => hay.includes(word));
}

/**
 * Step-by-step setup for each AI app, as tabs: the same AiSetupGuides component and entries as
 * Account → AI apps. almdam://guide/ai-setup sends AI apps the same steps.
 */
function SetupGuides({ guides }: { guides: readonly AiSetupGuide[] }) {
  const tint = tintFor("integrations");
  return (
    <section id="ai-setup" className="scroll-mt-[var(--header-h)] space-y-4" aria-labelledby="help-ai-setup">
      <h2
        id="help-ai-setup"
        className={`flex scroll-mt-[var(--header-h)] items-center gap-2 rounded-lg border-l-4 px-3 py-2 text-lg font-semibold text-ink ${tint.border} ${tint.band}`}
      >
        <Bot className={`h-4 w-4 ${tint.icon}`} aria-hidden />
        Connect an AI app
      </h2>
      <p className="text-sm text-ink-muted">
        Connect an AI app so it can find and pull files you can see. See your connections and disconnect on{" "}
        <Link href="/account/ai" className="link">
          Account, then AI apps
        </Link>
        .
      </p>
      <div className={`card overflow-hidden border-l-4 p-4 ${tint.border}`}>
        <AiSetupGuides guides={guides} />
      </div>
    </section>
  );
}

export function HelpGuide({ isAdmin = false }: { isAdmin?: boolean }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const visible = useMemo(() => HELP_ARTICLES.filter((article) => matches(article, q)), [q]);
  const roles = ROLES.filter((row) => isAdmin || !row.adminOnly);
  const showRoles =
    !q ||
    roles.some((row) => row.role.toLowerCase().includes(q) || row.can.toLowerCase().includes(q)) ||
    q.split(/\s+/).some((word) => "roles guest viewer contributor approver admin".includes(word));
  const sections = HELP_SECTIONS.filter((section) => section.id !== "roles").filter((section) =>
    visible.some((article) => article.section === section.id),
  );
  const setupGuides = AI_SETUP_GUIDES.filter((guide) => setupMatches(guide, q));

  return (
    <div className="space-y-6">
      {/* Wall's large rounded search (redesign mix). */}
      <label className="relative block max-w-xl text-sm">
        <span className="sr-only">Search the guide</span>
        <Search className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-ink-faint" aria-hidden />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search the guide"
          className="field h-12 w-full rounded-full pl-12 text-base shadow-card"
        />
      </label>
      <div className="lg:grid lg:grid-cols-[14rem_minmax(0,1fr)] lg:items-start lg:gap-8">
        <nav aria-label="Guide sections" className="lg:sticky lg:top-[var(--header-h)]">
          <div className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
            {sections.map((section) => {
              const tint = tintFor(section.id);
              return (
                <a
                  key={section.id}
                  href={`#help-${section.id}`}
                  className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm text-ink hover:bg-subtle lg:rounded-md lg:border-0 lg:bg-transparent lg:px-2"
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${tint.dot}`} aria-hidden />
                  {section.label}
                </a>
              );
            })}
            {setupGuides.length > 0 ? (
              <a
                href="#ai-setup"
                className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm text-ink hover:bg-subtle lg:rounded-md lg:border-0 lg:bg-transparent lg:px-2"
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${tintFor("integrations").dot}`} aria-hidden />
                Connect an AI app
              </a>
            ) : null}
            {showRoles ? (
              <a
                href="#help-roles"
                className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm text-ink hover:bg-subtle lg:rounded-md lg:border-0 lg:bg-transparent lg:px-2"
              >
                <span className={`h-2 w-2 shrink-0 rounded-full ${tintFor("roles").dot}`} aria-hidden />
                Roles explained
              </a>
            ) : null}
          </div>
        </nav>
        <div className="mt-6 space-y-10 lg:mt-0">
          {sections.map((section) => {
            const articles = visible.filter((article) => article.section === section.id);
            const tint = tintFor(section.id);
            const Icon = SECTION_ICON[section.id];
            return (
              <details key={`${section.id}-${q ? "search" : "browse"}`} open className="group">
                <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  <span
                    id={`help-${section.id}`}
                    className={`flex scroll-mt-[var(--header-h)] items-center gap-2 rounded-lg border-l-4 px-3 py-2 ${tint.border} ${tint.band}`}
                  >
                    <Icon className={`h-4 w-4 ${tint.icon}`} aria-hidden />
                    <span className="text-lg font-semibold text-ink">{section.label}</span>
                  </span>
                </summary>
                <div className="mt-4 space-y-6">
                  {articles.map((article) => (
                    <article
                      key={article.id}
                      id={article.id}
                      className={`card scroll-mt-[var(--header-h)] overflow-hidden border-l-4 ${tint.border}`}
                    >
                      <div className={`px-4 py-3 ${tint.band}`}>
                        <h3 className="text-base font-semibold text-ink">{article.title}</h3>
                        <p className="mt-1 text-base leading-snug text-ink">{article.what}</p>
                      </div>
                      <div className="space-y-4 p-4">
                        <div>
                          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">When to use it</p>
                          <p className="mt-1 text-sm text-ink">{article.when}</p>
                        </div>
                        {article.off ? (
                          <div>
                            <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">When it&apos;s off</p>
                            <p className="mt-1 text-sm text-ink">{article.off}</p>
                          </div>
                        ) : null}
                        <div className={`rounded-md px-3 py-2 ${tint.band}`}>
                          <p className="text-xs font-medium uppercase tracking-wide text-ink-muted">Example</p>
                          <p className="mt-1 text-sm text-ink">{article.example}</p>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </details>
            );
          })}
          {setupGuides.length > 0 ? <SetupGuides guides={setupGuides} /> : null}
          {showRoles ? (
            <section id="roles-explained" className="scroll-mt-[var(--header-h)]" aria-labelledby="help-roles">
              <h2
                id="help-roles"
                className={`flex scroll-mt-[var(--header-h)] items-center gap-2 rounded-lg border-l-4 px-3 py-2 ${tintFor("roles").border} ${tintFor("roles").band}`}
              >
                <KeyRound className={`h-4 w-4 ${tintFor("roles").icon}`} aria-hidden />
                Roles explained
              </h2>
              <p className="mt-3 text-sm text-ink-muted">A higher role can do everything a lower role can.</p>
              <div className="card mt-3 overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Role</th>
                      <th scope="col">Can do</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roles.map((row) => (
                      <tr key={row.role}>
                        <th scope="row" className="font-medium text-ink">
                          {row.role}
                        </th>
                        <td>{row.can}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
          {visible.length === 0 && !showRoles && setupGuides.length === 0 ? (
            <p className="text-sm text-ink-muted">Nothing in the guide matches that.</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
