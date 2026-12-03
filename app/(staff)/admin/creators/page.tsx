import Link from "next/link";
import { UserCheck } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { listTypedCreatorNames } from "@/lib/creator-merge";
import { LinkCreatorForm } from "./link-form";

export const metadata = { title: "Creator names" };

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/**
 * Admin → Creator names: names typed into "Who made this?" that have no ALMDAM account, how many
 * files each is on, the accounts each looks like, and Link to account. Linking moves every one of
 * those files to the account, so the Creator filter and search list the person once, by display name.
 */
export default async function CreatorNamesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const [user, sp] = await Promise.all([requireRole("admin"), searchParams]);
  if (user instanceof Response) return null;
  const q = first(sp.q).trim();
  const names = await listTypedCreatorNames({ q });
  const withSuggestion = names.filter((row) => row.suggested.length > 0).length;

  return (
    <>
      <PageHeader
        back={{ href: "/admin", label: "Admin" }}
        title="Creator names"
        subtitle="Names typed into “Who made this?” that are not linked to an ALMDAM account. When one is really someone with an account, link it: those files then show that person, and the typed name leaves the Creator filter and search."
      />
      <form className="mb-4 flex flex-wrap items-end gap-3" action="/admin/creators">
        <label className="block text-sm">
          <span className="field-label">Search</span>
          <input type="search" name="q" defaultValue={q} placeholder="Typed name" className="field mt-1 w-64" />
        </label>
        <button type="submit" className="btn btn-secondary">
          Apply
        </button>
        {q ? (
          <Link href="/admin/creators" className="btn btn-ghost">
            Show all
          </Link>
        ) : null}
      </form>

      {names.length === 0 ? (
        <EmptyState
          icon={UserCheck}
          title={q ? "No typed names match" : "Every Creator is linked"}
          description={
            q
              ? "Try other words."
              : "No file credits a typed name without an account. Names ALMDAM writes itself (Branding import, Outside upload, Unknown) are not listed."
          }
        />
      ) : (
        <>
          <p className="mb-2 text-sm text-ink-muted">
            {names.length.toLocaleString()} typed {names.length === 1 ? "name" : "names"}
            {withSuggestion > 0 ? ` · ${withSuggestion.toLocaleString()} look like someone with an account` : ""}. Nothing is linked
            until you choose.
          </p>
          <div className="card overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Typed name</th>
                  <th scope="col">Files</th>
                  <th scope="col">Link to account</th>
                </tr>
              </thead>
              <tbody>
                {names.map((row) => (
                  <tr key={row.nameKey}>
                    <td className="align-top">
                      <span className="font-medium text-ink">{row.name}</span>
                    </td>
                    <td className="align-top tabular-nums">
                      <Link className="link" href={`/?creator=${encodeURIComponent(row.nameKey)}`}>
                        {row.files.toLocaleString()} {row.files === 1 ? "file" : "files"}
                      </Link>
                    </td>
                    <td className="min-w-[22rem] align-top">
                      <LinkCreatorForm
                        nameKey={row.nameKey}
                        name={row.name}
                        files={row.files}
                        suggested={row.suggested.map((account) => ({
                          id: account.id,
                          name: account.displayName ?? account.email,
                          email: account.email,
                        }))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
