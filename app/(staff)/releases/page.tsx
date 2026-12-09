import Link from "next/link";
import { connection } from "next/server";
import { CalendarClock, FileSignature, Plus } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { listReleasesPage } from "@/lib/photo-releases";
import { SCREEN_BATCH_SIZE } from "@/lib/screen-batches-rules";
import { utcToday } from "@/lib/photo-release-rules";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { ReleasesTable } from "@/app/components/releases/ReleasesTable";

export const metadata = { title: "Photo releases" };

export default async function ReleasesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("approver");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  // A screen at a time: the first 100 here, the rest as the list scrolls (ReleasesTable).
  const { releases, hasMore } = await listReleasesPage({ q, offset: 0, limit: SCREEN_BATCH_SIZE });
  const today = utcToday();

  return (
    <>
      <PageHeader
        title="Photo releases"
        subtitle="Signed consent for identifiable people. Assets linked to an expired or revoked release are restricted automatically."
        actions={
          <>
            {hasRole(user.role, "admin") ? (
              <Link href="/releases/expiring" className="btn btn-secondary">
                <CalendarClock aria-hidden />
                Expiring soon
              </Link>
            ) : null}
            <Link href="/releases/new" className="btn btn-primary">
              <Plus aria-hidden />
              New release
            </Link>
          </>
        }
      />
      <form method="get" className="mb-4 flex max-w-md items-center gap-2">
        <label className="sr-only" htmlFor="release-search">
          Search releases
        </label>
        <input
          id="release-search"
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Name, guardian, or facility"
          className="field w-full"
        />
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
      </form>
      {releases.length === 0 ? (
        <EmptyState
          icon={FileSignature}
          title={q ? "No releases match" : "No photo releases yet"}
          description="Record a signed release, upload the form, then link it to the photos it covers."
          action={q ? undefined : { href: "/releases/new", label: "New release" }}
        />
      ) : (
        <ReleasesTable initial={releases} hasMore={hasMore} q={q} today={today} />
      )}
    </>
  );
}
