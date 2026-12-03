import { Globe, MailPlus, Users } from "lucide-react";
import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import { preapproveHelp, rolesForAssignment, type AppRole } from "@/lib/auth-rules";
import { addDomain, addInvite, removeDomain, removeInvite } from "./actions";
import { UserRoleForm } from "./user-role-form";

const field = "field";

function lastSignIn(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

type UserRow = {
  id: string;
  email: string;
  role: AppRole;
  active: boolean;
  last_sign_in_at: string | null;
  /** Access grants that change what the role gives. */
  access_changes?: number;
};

export function UsersAccess({
  users,
  domains,
  invites,
  guestEnabled,
  savedUserId,
}: {
  users: UserRow[];
  domains: { domain: string }[];
  invites: { email: string; role: AppRole }[];
  guestEnabled: boolean;
  savedUserId: string | null;
}) {
  const inviteRoles = rolesForAssignment({ guestEnabled });
  return (
    <div className="space-y-6">
      <p className="text-sm text-ink-muted">
        A higher role can do everything a lower role can. Guest, Viewer, Contributor, Approver, then Admin. To give one
        person more or less than their role without changing it, use Access next to their name.
      </p>

      <section id="users" className="card scroll-mt-[calc(var(--header-h)+0.75rem)] overflow-hidden" aria-labelledby="users-heading">
        <div className="card-header">
          <h3 id="users-heading" className="section-title flex items-center gap-2">
            <Users className="h-4 w-4 text-ink-muted" aria-hidden />
            Users
          </h3>
          <span className="badge">{users.length}</span>
        </div>
        {users.length === 0 ? (
          <p className="card-section text-sm text-ink-muted">No one has signed in yet.</p>
        ) : (
          <>
            <div className="hidden grid-cols-[minmax(0,1fr)_9rem_8rem_9rem_auto] gap-3 border-b border-border bg-subtle px-5 py-2 text-xs font-semibold tracking-wide text-ink-muted uppercase md:grid">
              <span>Email</span>
              <span>Role</span>
              <span>Status</span>
              <span>Last sign-in</span>
              <span className="sr-only">Save</span>
            </div>
            <ul className="divide-y divide-border">
              {users.map((row) => (
                <li key={row.id} className="px-5 py-3">
                  <UserRoleForm
                    id={row.id}
                    email={row.email}
                    role={row.role}
                    active={row.active}
                    saved={savedUserId === row.id}
                    lastSignIn={row.last_sign_in_at ? lastSignIn(row.last_sign_in_at) : "Never"}
                    changes={row.access_changes ?? 0}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section id="allowed-domains" className="card scroll-mt-[calc(var(--header-h)+0.75rem)] overflow-hidden" aria-labelledby="domains-heading">
        <div className="card-header">
          <h3 id="domains-heading" className="section-title flex items-center gap-2">
            <Globe className="h-4 w-4 text-ink-muted" aria-hidden />
            Allowed domains
          </h3>
        </div>
        <p className="card-section pb-0 text-sm text-ink-muted">
          Anyone at these domains can sign in and starts as a viewer. A subdomain is not included.
        </p>
        <ul className="mx-5 mt-3 divide-y divide-border rounded-lg border border-border">
          {domains.length === 0 ? <li className="px-3 py-2.5 text-sm text-ink-muted">No domains yet.</li> : null}
          {domains.map((row) => (
            <li key={row.domain} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="font-medium text-ink">{row.domain}</span>
              <NoticeForm action={removeDomain}>
                <input type="hidden" name="domain" value={row.domain} />
                <SubmitButton idle="Remove" pending="Removing…" className="btn btn-ghost btn-xs" />
              </NoticeForm>
            </li>
          ))}
        </ul>
        <NoticeForm action={addDomain} className="card-section flex flex-wrap items-center gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Domain</span>
            <input name="domain" placeholder="example.com" className={`${field} w-full`} />
          </label>
          <SubmitButton idle="Add domain" pending="Saving…" />
        </NoticeForm>
      </section>

      <section id="invites" className="card scroll-mt-[calc(var(--header-h)+0.75rem)] overflow-hidden" aria-labelledby="invites-heading">
        <div className="card-header">
          <h3 id="invites-heading" className="section-title flex items-center gap-2">
            <MailPlus className="h-4 w-4 text-ink-muted" aria-hidden />
            Pre-approve email
          </h3>
        </div>
        <p className="card-section pb-0 text-sm text-ink-muted">{preapproveHelp(domains.map((row) => row.domain))}</p>
        <ul className="mx-5 mt-3 divide-y divide-border rounded-lg border border-border">
          {invites.length === 0 ? <li className="px-3 py-2.5 text-sm text-ink-muted">No invites yet.</li> : null}
          {invites.map((row) => (
            <li key={row.email} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-ink">{row.email}</span>
                <span className="badge capitalize">{row.role}</span>
              </span>
              <NoticeForm action={removeInvite}>
                <input type="hidden" name="email" value={row.email} />
                <SubmitButton idle="Remove" pending="Removing…" className="btn btn-ghost btn-xs" />
              </NoticeForm>
            </li>
          ))}
        </ul>
        <NoticeForm action={addInvite} className="card-section flex flex-wrap items-center gap-2">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Email</span>
            <input type="email" name="email" placeholder="name@example.com" className={`${field} w-full`} />
          </label>
          <label>
            <span className="sr-only">Role</span>
            <select name="role" defaultValue="viewer" className={field}>
              {inviteRoles.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </label>
          <SubmitButton idle="Pre-approve email" pending="Saving…" />
        </NoticeForm>
      </section>
    </div>
  );
}
