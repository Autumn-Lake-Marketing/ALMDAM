import { connection } from "next/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { CAPABILITY_INFO, GRANT_STATE_LABEL, ROLE_WORD, isCapability, isGrantState } from "@/lib/access-grant-rules";
import { APP_ROLES, isAppRole } from "@/lib/auth-rules";
import { accessGrantsReady, getPersonAccess, listGrantEvents } from "@/lib/access-grants";
import { listFacilities } from "@/lib/assets";
import { getFeatureFlags, guestRoleEnabled } from "@/lib/feature-flags";
import { getUserFacility, profileFacilityReady } from "@/lib/user-admin";
import { AccessGrantForm, CreatorMatchForm, ProfileFacilityForm } from "./access-form";
import { DisplayNameForm } from "@/app/components/DisplayNameForm";
import { displayNamesReady, getDisplayName, listCreatorMatches } from "@/lib/display-names";
import { possibleMatchLine } from "@/lib/display-name-rules";
import { saveDisplayNameAction } from "../actions";

export const metadata = { title: "Access" };

function when(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

/** Admin → Access → one person: their role's defaults, what was added or taken away, and the change log. */
export default async function PersonAccessPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const [user, { id }] = await Promise.all([requireRole("admin"), params]);
  if (user instanceof Response) return null;
  const [person, events, ready, facilities, facility, facilityReady, flags, displayName, namesReady, matches] = await Promise.all([
    getPersonAccess(id),
    listGrantEvents({ targetUserId: id, limit: 100 }),
    accessGrantsReady(),
    listFacilities(),
    getUserFacility(id),
    profileFacilityReady(),
    getFeatureFlags(),
    getDisplayName(id).catch(() => null),
    displayNamesReady(),
    listCreatorMatches(id),
  ]);
  if (!person) notFound();
  // Guest is offered only while the Guest role is on (or the person already is one), as in Settings.
  const roles = APP_ROLES.filter((item) => item !== "guest" || guestRoleEnabled(flags) || person.role === "guest");

  return (
    <>
      <PageHeader
        back={{ href: "/admin/access", label: "Access" }}
        title={displayName ? `${displayName} (${person.email})` : person.email}
        subtitle={
          <>
            {ROLE_WORD[person.role]}
            {person.active ? "" : " · Inactive"}. Change the role here, or add to or take away from what the role gives. You
            confirm what they lose and gain before it is saved. Deactivate people in{" "}
            <Link className="link" href="/settings/users">
              Settings, Users &amp; access
            </Link>
            .
          </>
        }
      />
      <div className="space-y-6">
        <section className="card overflow-hidden" aria-labelledby="person-name-heading">
          <div className="card-header">
            <h2 id="person-name-heading" className="section-title">
              Name
            </h2>
          </div>
          <div className="card-section">
            <DisplayNameForm
              action={saveDisplayNameAction}
              userId={person.id}
              initial={displayName ?? ""}
              ready={namesReady}
              label="Display name"
              hint={
                displayName
                  ? "Shown in the header and on files this person made, instead of their email."
                  : "Not set yet: they are asked for it the next time they use ALMDAM."
              }
            />
          </div>
          {matches.length > 0 ? (
            <div className="divide-y divide-border border-t border-border">
              {matches.map((match) => (
                <CreatorMatchForm key={match.nameKey} userId={person.id} match={{ ...match, line: possibleMatchLine(match.files, match.name) }} />
              ))}
            </div>
          ) : null}
        </section>
        <AccessGrantForm userId={person.id} email={person.email} role={person.role} states={person.states} ready={ready} roles={roles} />
        <ProfileFacilityForm
          userId={person.id}
          facilityId={facility?.id ?? null}
          facilities={facilities.map((item) => ({ id: item.id, name: item.name }))}
          ready={facilityReady}
        />

        <section className="card overflow-hidden" aria-labelledby="access-log-heading">
          <div className="card-header">
            <h2 id="access-log-heading" className="section-title">
              Changes
            </h2>
            <span className="badge">{events.length}</span>
          </div>
          {events.length === 0 ? (
            <p className="card-section text-sm text-ink-muted">No access changes for this person yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Changed by</th>
                    <th scope="col">Capability</th>
                    <th scope="col">Change</th>
                    <th scope="col">Their role then</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event.id}>
                      <td className="whitespace-nowrap text-sm">{when(event.occurred_at)}</td>
                      <td className="text-sm">{event.actor_email}</td>
                      <td className="text-sm">{isCapability(event.capability) ? CAPABILITY_INFO[event.capability].label : event.capability}</td>
                      <td className="text-sm">
                        {isGrantState(event.previous_effect) ? GRANT_STATE_LABEL[event.previous_effect] : event.previous_effect} →{" "}
                        <span className="font-medium text-ink">{isGrantState(event.effect) ? GRANT_STATE_LABEL[event.effect] : event.effect}</span>
                      </td>
                      <td className="text-sm">{isAppRole(event.target_role) ? ROLE_WORD[event.target_role] : event.target_role}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
