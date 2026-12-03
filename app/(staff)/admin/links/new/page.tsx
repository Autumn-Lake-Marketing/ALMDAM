import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { LinkForm } from "@/app/components/LinkForm";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { listDescriptiveTags, listFacilities } from "@/lib/assets";
import { listCollectionOptions } from "@/lib/collections";
import { listRegions } from "@/lib/regions";

export const metadata = { title: "New outside upload link" };

export default async function NewLinkPage() {
  await connection();
  const user = await requireRole("approver");
  if (user instanceof Response) return null;
  const [facilities, regions, existingTags, collections] = await Promise.all([
    listFacilities(),
    listRegions(),
    listDescriptiveTags(),
    // Files from the link go into these collections: only ones this person may add files to.
    listCollectionOptions(user, "add"),
  ]);

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader back={{ href: "/admin/links", label: "Outside upload links" }} title="New outside upload link" />
      <LinkForm facilities={facilities} regions={regions} existingTags={existingTags} collections={collections} />
    </div>
  );
}
