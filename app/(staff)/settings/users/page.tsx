import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import type { AppRole } from "@/lib/auth-rules";
import { getFeatureFlags, guestRoleEnabled } from "@/lib/feature-flags";
import { loadGrantRowsFor } from "@/lib/access-grants";
import { grantsThatCount } from "@/lib/access-grant-rules";
import { SectionSettings } from "../section-settings";
import { UsersAccess } from "../users-access";

type UserRow = {
  id: string;
  email: string;
  role: AppRole;
  active: boolean;
  last_sign_in_at: string | null;
};

export const metadata = { title: "Settings – Users & access" };

export default async function UsersSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const savedRaw = Array.isArray(sp.saved) ? sp.saved[0] : sp.saved;
  const [users, domains, invites, flags] = await Promise.all([
    db().query<UserRow>(
      `select id, email, role::text as role, active, last_sign_in_at::text as last_sign_in_at
         from asset_library.app_users
        order by email`,
    ),
    db().query<{ domain: string }>(`select domain from asset_library.allowed_domains order by domain`),
    db().query<{ email: string; role: AppRole }>(
      `select email, role::text as role from asset_library.user_invites order by email`,
    ),
    getFeatureFlags(),
  ]);
  const grants = await loadGrantRowsFor(users.rows.map((row) => row.id));
  const rows = users.rows.map((row) => ({ ...row, access_changes: grantsThatCount(row.role, grants.get(row.id) ?? []).length }));
  return (
    <div className="space-y-6">
      <SectionSettings section="users" flags={flags} />
      <UsersAccess
        users={rows}
        domains={domains.rows}
        invites={invites.rows}
        guestEnabled={guestRoleEnabled(flags)}
        savedUserId={savedRaw && savedRaw !== "user" && savedRaw !== "domain" && savedRaw !== "invite" ? savedRaw : null}
      />
    </div>
  );
}
