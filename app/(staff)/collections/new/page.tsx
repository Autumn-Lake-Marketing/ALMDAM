import { requireCapability } from "@/lib/auth";
import { CollectionForm } from "@/app/components/CollectionForm";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { seesEveryCollection } from "@/lib/collection-access-rules";

export const metadata = { title: "Create collection" };

export default async function NewCollectionPage() {
  const user = await requireCapability("collections");
  if (user instanceof Response) return null;
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader back={{ href: "/collections", label: "All collections" }} title="Create collection" />
      <CollectionForm canFeature={seesEveryCollection(user)} />
    </div>
  );
}
