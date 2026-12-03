import Link from "next/link";
import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { Plus } from "lucide-react";
import { LinksList } from "@/app/components/LinksList";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { listUploadLinks } from "@/lib/upload-links";

export const metadata = { title: "Outside upload links" };

export default async function LinksPage() {
  await connection();
  const user = await requireRole("approver");
  if (user instanceof Response) return null;
  const links = await listUploadLinks();

  return (
    <div>
      <PageHeader
        title="Outside upload links"
        subtitle="Links you can send so people outside the company can upload files."
        actions={
          <Link href="/admin/links/new" className="btn btn-primary">
            <Plus aria-hidden />
            New link
          </Link>
        }
      />
      <LinksList
        links={links.map((l) => ({
          id: l.id,
          token: l.token,
          name: l.name,
          active: l.active,
          expires_at: l.expires_at,
          creator_id: l.creator_id,
          created_at: l.created_at,
          core: l.core,
          require_creator: l.require_creator,
        }))}
      />
    </div>
  );
}
