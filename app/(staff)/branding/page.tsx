import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { can } from "@/lib/access-grant-rules";
import { ChevronRight, Layers, Palette, Plus, Search } from "lucide-react";
import { AssetImage } from "@/app/components/AssetPreview";
import { CoreSwatchStrip } from "@/app/components/ui/CoreSwatchStrip";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { QuietRefresh } from "@/app/components/ui/QuietRefresh";
import { CoreKitGrid, type CoreKitCard } from "@/app/components/CoreKitGrid";
import { previewTileMatte } from "@/lib/core-layout";
import { listCoreKitsForRole } from "@/lib/core-kits";
import { matchingCoreKitIds } from "@/lib/library";
import { serverNow } from "@/lib/server-time";
import {
  CORE_SECTIONS,
  coreSectionHref,
  coreSectionId,
  coreSectionTitle,
  parseCoreSectionParam,
  type CoreSectionId,
} from "@/lib/core-sections";

function kitsInSection(kits: CoreKitCard[], id: CoreSectionId): CoreKitCard[] {
  return kits.filter((k) => coreSectionId(k.name) === id);
}

/** Most characters of a Branding search, as in the Library's search bar. */
const SEARCH_MAX = 200;

function searchWords(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? "").trim().slice(0, SEARCH_MAX);
}

/**
 * Branding: the corporate brand and each facility's kit. `?q=` searches kits the same way the
 * Library's Branding cards match (kit name or description, or a logo matching every word; "logo"
 * finds every kit). "See all Branding logos" in a Library search, and old Library links with
 * `type=core`, open this page with the words.
 */
export const metadata = { title: "Branding" };

export default async function CoreKitsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [user, sp] = await Promise.all([requireRole("viewer"), searchParams]);
  if (user instanceof Response) return null;
  const q = searchWords(sp.q);
  const [kits, matchIds] = await Promise.all([
    listCoreKitsForRole(user.role),
    q ? matchingCoreKitIds(q) : Promise.resolve(null),
  ]);
  const section = parseCoreSectionParam(sp.section);
  if (section === "corporate" && !q) redirect("/branding/brand/corporate");
  const browseSections: { id: CoreSectionId; title: string }[] = [
    ...CORE_SECTIONS.filter((s) => s.id === "corporate" || kitsInSection(kits, s.id).length > 0),
    ...(kitsInSection(kits, "other").length > 0 ? [{ id: "other" as const, title: "Other" }] : []),
  ];
  const sectionKits = section ? kitsInSection(kits, section) : [];
  // With words: the matching kits (within the section when one is open).
  const found = matchIds ? (section ? sectionKits : kits).filter((kit) => matchIds.has(kit.id)) : null;

  // Branding upload needs the Contributor role and Upload files (it uses the same upload routes).
  const canUpload = hasRole(user.role, "contributor") && can(user, "upload");

  return (
    <div>
      <QuietRefresh renderedAt={serverNow()} />
      <PageHeader
        back={section || q ? { href: "/branding", label: "All branding" } : undefined}
        title={section ? coreSectionTitle(section) : "Branding"}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            Logo kits with labeled variants. Downloads go through the kit builder.
            <CoreSwatchStrip />
          </span>
        }
        actions={
          <>
            <Link href="/branding/templates" className="btn btn-secondary">
              <Palette aria-hidden />
              Brand templates
            </Link>
            {canUpload ? (
              <Link href="/branding/new" className="btn btn-primary">
                <Plus aria-hidden />
                Upload branding asset
              </Link>
            ) : null}
          </>
        }
      />
      <form method="get" action="/branding" role="search" className="mb-5 flex max-w-xl items-center gap-2">
        {section ? <input type="hidden" name="section" value={section} /> : null}
        <label htmlFor="branding-search" className="sr-only">
          Search Branding
        </label>
        <span className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" aria-hidden />
          <input
            id="branding-search"
            type="search"
            name="q"
            defaultValue={q}
            maxLength={SEARCH_MAX}
            placeholder="Search logos by facility or name"
            className="field w-full pl-8"
          />
        </span>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {q ? (
          <Link href={section ? coreSectionHref(section) : "/branding"} className="btn btn-ghost">
            Clear
          </Link>
        ) : null}
      </form>
      {found ? (
        found.length === 0 ? (
          <EmptyState
            icon={Layers}
            title={`No Branding kits for “${q}”`}
            description="Try other words, such as a facility name or “logo”."
            action={{ href: section ? coreSectionHref(section) : "/branding", label: "Clear search" }}
          />
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-ink-muted" role="status">
              {found.length} {found.length === 1 ? "kit matches" : "kits match"} “{q}”
            </p>
            <CoreKitGrid kits={found} />
          </div>
        )
      ) : kits.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="No Branding kits yet"
          description="Branding kits hold logos and wordmarks with labeled variants."
          action={canUpload ? { href: "/branding/new", label: "Upload logos and variants" } : undefined}
        />
      ) : section ? (
        sectionKits.length === 0 ? (
          <EmptyState icon={Layers} title={`No ${coreSectionTitle(section)} kits yet`} />
        ) : (
          <CoreKitGrid kits={sectionKits} />
        )
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
          {browseSections.map((s) => {
            const group = kitsInSection(kits, s.id);
            const cover = group.find((k) => k.cover)?.cover ?? null;
            const tile = cover ? previewTileMatte(cover.filename) : "white";
            return (
              <li key={s.id}>
                <Link
                  href={s.id === "corporate" ? "/branding/brand/corporate" : coreSectionHref(s.id)}
                  className="card group block h-full overflow-hidden transition-[box-shadow,border-color] hover:border-border-strong hover:shadow-raised"
                >
                  <span className={`block border-b border-border p-3 ${tile === "black" ? "bg-black" : "bg-white"}`}>
                    {cover ? (
                      <AssetImage
                        src={cover.media.core}
                        alt={s.title}
                        objectFit="contain"
                        matte={tile}
                        className="aspect-[4/3] w-full"
                      />
                    ) : (
                      <span className="flex aspect-[4/3] w-full items-center justify-center text-sm text-ink-muted">
                        {s.title}
                      </span>
                    )}
                  </span>
                  <span className="flex items-center justify-between gap-2 px-3.5 py-3">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold text-ink">{s.title}</span>
                      <span className="block text-xs text-ink-muted">
                        {s.id === "corporate"
                          ? "All layouts"
                          : s.id === "facility"
                            ? `${group.length} ${group.length === 1 ? "facility" : "facilities"}`
                            : `${group.length} ${group.length === 1 ? "kit" : "kits"}`}
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
