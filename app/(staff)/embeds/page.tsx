import Link from "next/link";
import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { embedLinksEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { builtinBySlug } from "@/lib/download-sizes";
import { isMissingRelation, listEmbedsForAdmin, type EmbedAdminFilter } from "@/lib/embeds";
import { InfoTip } from "@/app/components/ui/InfoTip";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { LocalTime } from "@/app/components/LocalTime";
import { RevokeEmbedButton } from "./revoke-button";

export const metadata = { title: "Embeds" };

function filterOf(value: string | string[] | undefined): EmbedAdminFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === "revoked" ? "revoked" : "active";
}

export default async function EmbedsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [user, sp, flags] = await Promise.all([requireRole("admin"), searchParams, getFeatureFlags()]);
  if (user instanceof Response) return null;
  if (!embedLinksEnabled(flags)) return null;

  const filter = filterOf(sp.status);
  let rows: Awaited<ReturnType<typeof listEmbedsForAdmin>> = [];
  let unavailable = false;
  try {
    rows = await listEmbedsForAdmin(filter);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    unavailable = true;
  }

  return (
    <>
      <PageHeader
        title={
          <span className="inline-flex items-center gap-2">
            Embed links
            <InfoTip id="embed_links_enabled" label="About embed links" />
          </span>
        }
        subtitle="Images you can place on a website. Switching one off stops it for good."
        back={{ href: "/admin", label: "Admin" }}
      />
      <div className="mb-4 flex gap-2">
        <Link href="/embeds?status=active" className={filter === "active" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}>
          Active
        </Link>
        <Link
          href="/embeds?status=revoked"
          className={filter === "revoked" ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm"}
        >
          Revoked
        </Link>
      </div>
      {unavailable ? (
        <p className="text-sm text-ink-muted">Embed links are not in the database yet. Apply the migration, then reload.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-muted">{filter === "revoked" ? "No revoked embeds." : "No active embeds."}</p>
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Created</th>
                <th scope="col">Asset</th>
                <th scope="col">Preset</th>
                <th scope="col">By</th>
                <th scope="col">Hits</th>
                <th scope="col">Last hit</th>
                <th scope="col">Status</th>
                {filter === "active" ? <th scope="col"> </th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <LocalTime value={row.created_at} />
                  </td>
                  <td>
                    <Link href={`/assets/${row.asset_id}`} className="link">
                      Open file
                    </Link>
                  </td>
                  <td>{builtinBySlug(row.preset_slug)?.name ?? "Custom size"}</td>
                  <td className="break-all">{row.created_by_email}</td>
                  <td className="tabular-nums">{row.hit_count}</td>
                  <td>{row.last_hit_at ? <LocalTime value={row.last_hit_at} /> : "—"}</td>
                  <td>{row.revoked_at ? "Revoked" : "Active"}</td>
                  {filter === "active" ? (
                    <td>
                      <RevokeEmbedButton id={row.id} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
