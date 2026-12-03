import Link from "next/link";
import { connection } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { FolderOpen, Lock, Plus, Star, Users } from "lucide-react";
import { AssetImage } from "@/app/components/AssetPreview";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { IntentLink } from "@/app/components/library/IntentLink";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { QuietRefresh } from "@/app/components/ui/QuietRefresh";
import { listArchivedCollections, listCollectionFanFiles, listCollections } from "@/lib/collections";
import { presentForPerson, presentWithCoverForPerson } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { early } from "@/lib/early";
import { serverNow } from "@/lib/server-time";
import { can } from "@/lib/access-grant-rules";
import { collectionRights, seesEveryCollection } from "@/lib/collection-access-rules";

export const metadata = { title: "Collections" };

/** How this person reaches a collection, when it is not the usual way. */
function accessWord(via: ReturnType<typeof collectionRights>["via"]): string {
  if (via === "full") return " · Full access";
  if (via === "viewer") return " · Viewer";
  return "";
}

/**
 * Collections this person may see: every one for admins; otherwise the ones open to everyone with
 * View Collections (when they have it) plus the ones an admin added them to
 * (lib/collection-access-rules.ts). Someone with neither gets 403.
 */
export default async function CollectionsPage() {
  await connection();
  // The archived list does not depend on the person; it starts with the sign-in check and is shown to admins only.
  const archivedP = early(listArchivedCollections());
  const user = await requireCollectionsAccess();
  if (user instanceof Response) return null;
  const isAdmin = seesEveryCollection(user);
  const [live, archived] = await Promise.all([listCollections(user), isAdmin ? archivedP : Promise.resolve([])]);
  // Shelves card stacks (redesign mix): up to two more cover-eligible files fan behind each cover.
  const fanFiles = await listCollectionFanFiles(live);
  const media = await mediaDelivery({
    assetIds: [...mediaIdsOf(live.map((library) => ({ cover: library.cover }))), ...Object.values(fanFiles).flat().map((file) => file.id ?? "")].filter(Boolean),
  });
  const libraries = live.map((library) => presentWithCoverForPerson(user, library, media));
  const fans = Object.fromEntries(
    Object.entries(fanFiles).map(([id, files]) => [id, files.map((file) => presentForPerson(user, file, media))]),
  );
  // Making a collection needs View Collections; people who were only added to some cannot.
  const canCreate = can(user, "collections");

  return (
    <div>
      <QuietRefresh renderedAt={serverNow()} />
      <PageHeader
        title="Collections"
        subtitle={
          canCreate
            ? "Curated sets of assets you can feature on the home page or share. Files sent for a request stay on that request."
            : "The collections an admin added you to."
        }
        actions={
          canCreate ? (
            <Link href="/collections/new" className="btn btn-primary">
              <Plus aria-hidden />
              New collection
            </Link>
          ) : undefined
        }
      />
      {libraries.length === 0 ? (
        <EmptyState
          icon={FolderOpen}
          title="No collections yet"
          description={canCreate ? "Group assets for a campaign, a facility, or a partner." : "When an admin adds you to a collection, it shows here."}
          action={canCreate ? { href: "/collections/new", label: "Create a collection" } : undefined}
        />
      ) : (
        // Shelves: soft cards on the page colour, each with its cover fanned over two more files.
        <ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {libraries.map((library) => {
            const behind = fans[library.id] ?? [];
            return (
              <li key={library.id} className="shelf-card group relative">
                <IntentLink href={`/collections/${library.id}`} className="coll-fan" tabIndex={-1} aria-hidden>
                  {library.cover ? (
                    <>
                      {behind.slice(0, 2).map((file, index) => (
                        <span key={file.id ?? index} className="coll-fan-card" data-fan={index === 0 ? "left" : "right"}>
                          <AssetImage src={file.media.grid} alt="" filename={file.filename ?? undefined} className="h-full w-full" />
                        </span>
                      ))}
                      <span className="coll-fan-card" data-fan="front">
                        <AssetImage src={library.cover.media.grid} alt={library.name} filename={library.cover.filename ?? undefined} className="h-full w-full" />
                      </span>
                    </>
                  ) : (
                    <span className="coll-fan-card coll-fan-empty" data-fan="front">
                      <FolderOpen className="h-6 w-6" aria-hidden />
                      No cover
                    </span>
                  )}
                </IntentLink>
                <div className="space-y-1 px-1 pt-3">
                  <p className="flex min-w-0 items-center gap-2" title={library.name}>
                    <IntentLink href={`/collections/${library.id}`} className="truncate text-[1.0625rem] font-bold text-ink hover:underline">
                      {library.name}
                    </IntentLink>
                    {library.featured ? (
                      <span className="badge shrink-0">
                        <Star className="h-3 w-3" aria-hidden />
                        Featured
                      </span>
                    ) : null}
                  </p>
                  <p className="text-sm text-ink-faint">
                    {library.asset_count} {library.asset_count === 1 ? "asset" : "assets"}
                    {accessWord(collectionRights(user, library).via)}
                  </p>
                  {library.visibility === "members" ? (
                    <p className="flex items-center gap-1.5 pt-0.5 text-sm font-medium text-primary-strong">
                      <Lock className="h-3.5 w-3.5" aria-hidden />
                      Limited
                      <span className="sr-only">: only people added to it can see it</span>
                    </p>
                  ) : (
                    <p className="flex items-center gap-1.5 pt-0.5 text-sm text-ink-muted">
                      <Users className="h-3.5 w-3.5" aria-hidden />
                      Everyone with Collections
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {archived.length > 0 ? (
        <section className="mt-8 space-y-2" aria-labelledby="archived-collections">
          <h2 id="archived-collections" className="text-sm font-semibold text-ink">
            Archived ({archived.length})
          </h2>
          <p className="text-sm text-ink-muted">Only admins see these. Open one and choose Edit to unarchive or delete it.</p>
          <ul className="divide-y divide-border rounded-2xl border border-border bg-surface">
            {archived.map((collection) => (
              <li key={collection.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                <Link href={`/collections/${collection.id}/edit`} className="truncate hover:underline">
                  {collection.name}
                </Link>
                <span className="shrink-0 text-xs text-ink-muted">
                  {collection.asset_count} {collection.asset_count === 1 ? "asset" : "assets"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
