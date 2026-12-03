import { connection } from "next/server";
import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { PageHeader } from "@/app/components/ui/PageHeader";
import {
  CAPABILITIES,
  CAPABILITY_INFO,
  GRANT_STATE_WORD,
  ROLE_DEFAULT_REVOKES_ALLOWED,
  ROLE_WORD,
  isCapability,
  isGrantState,
  roleHasByDefault,
} from "@/lib/access-grant-rules";
import { APP_ROLES } from "@/lib/auth-rules";
import { accessGrantsReady, listGrantEvents, listPeopleAccessPage } from "@/lib/access-grants";
import { SCREEN_BATCH_SIZE } from "@/lib/screen-batches-rules";
import { PeopleAccessTable, type PeopleAccessRow } from "@/app/components/admin/PeopleAccessTable";
import { peopleWithCreatorMatches } from "@/lib/display-names";

export const metadata = { title: "Access" };

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function when(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * Admin → Access: give one person a capability their role does not include, or take away one it
 * does, without changing their role (access grants phase 4). Admins only.
 */
export default async function AccessPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [user, sp] = await Promise.all([requireRole("admin"), searchParams]);
  if (user instanceof Response) return null;
  const q = first(sp.q).trim().toLowerCase();
  const show = first(sp.show) === "changed" ? "changed" : "";
  // Searched on the server, a screen at a time (PeopleAccessTable loads the rest as it scrolls).
  const [page, events, ready, withMatches] = await Promise.all([
    listPeopleAccessPage({ q, changedOnly: show === "changed", offset: 0, limit: SCREEN_BATCH_SIZE }),
    listGrantEvents({ limit: 25 }),
    accessGrantsReady(),
    peopleWithCreatorMatches(),
  ]);
  const rows: PeopleAccessRow[] = page.people.map((person) => ({
    id: person.id,
    email: person.email,
    display_name: person.display_name ?? null,
    role: person.role,
    active: person.active,
    changes: person.changes,
    creatorMatch: withMatches.has(person.id),
  }));

  return (
    <>
      <PageHeader
        back={{ href: "/admin", label: "Admin" }}
        title="Access"
        subtitle={
          ROLE_DEFAULT_REVOKES_ALLOWED
            ? "Give one person something their role does not include, or take away something it does, without changing their role."
            : "Give one person something their role does not include, without changing their role."
        }
      />
      {!ready ? (
        <p className="alert alert-warning mb-4">
          Access grants are not in the database yet. Everyone has exactly their role&apos;s defaults. Apply the migration
          20261024120000_access_grants.sql to make changes.
        </p>
      ) : null}

      <form className="mb-4 flex flex-wrap items-end gap-3" action="/admin/access">
        <label className="block text-sm">
          <span className="field-label">Search</span>
          <input type="search" name="q" defaultValue={first(sp.q)} placeholder="Email" className="field mt-1 w-64" />
        </label>
        <label className="block text-sm">
          <span className="field-label">Show</span>
          <select name="show" defaultValue={show} className="field mt-1">
            <option value="">Everyone ({page.everyone})</option>
            <option value="changed">Changed from their role ({page.changed})</option>
          </select>
        </label>
        <button type="submit" className="btn btn-secondary">
          Apply
        </button>
      </form>

      <div className="space-y-6">
        <PeopleAccessTable key={`${q}|${show}`} initial={rows} hasMore={page.hasMore} q={q} show={show} />

        <section className="card overflow-hidden" aria-labelledby="role-defaults-heading">
          <div className="card-header">
            <h2 id="role-defaults-heading" className="section-title">
              What each role includes
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Capability</th>
                  {APP_ROLES.map((role) => (
                    <th key={role} scope="col">
                      {ROLE_WORD[role]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {CAPABILITIES.map((capability) => (
                  <tr key={capability}>
                    <td className="text-sm font-medium text-ink">{CAPABILITY_INFO[capability].label}</td>
                    {APP_ROLES.map((role) => (
                      <td key={role} className="text-sm">
                        {roleHasByDefault(role, capability) ? "Yes" : "No"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="card-section field-hint">
            Everything else (Settings, people, Branding, photo releases, outside links, downloads) follows the role only.
            Guests can only browse and cannot be given more. At least one active admin always keeps every admin right.
          </p>
        </section>

        <section className="card overflow-hidden" aria-labelledby="recent-access-heading">
          <div className="card-header">
            <h2 id="recent-access-heading" className="section-title">
              Recent changes
            </h2>
          </div>
          {events.length === 0 ? (
            <p className="card-section text-sm text-ink-muted">No access changes yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {events.map((event) => (
                <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-2.5 text-sm">
                  <span>
                    <Link href={`/admin/access/${event.target_user_id}`} className="link">
                      {event.target_email}
                    </Link>
                    : {isCapability(event.capability) ? CAPABILITY_INFO[event.capability].label : event.capability}{" "}
                    <span className="font-medium text-ink">
                      {isGrantState(event.effect) ? GRANT_STATE_WORD[event.effect].toLowerCase() : event.effect}
                    </span>
                  </span>
                  <span className="text-ink-muted">
                    {event.actor_email} · {when(event.occurred_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
