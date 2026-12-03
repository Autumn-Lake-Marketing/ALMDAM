import { requireRole } from "@/lib/auth";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { HashHighlight } from "@/app/(staff)/settings/hash-highlight";
import { HelpGuide } from "./guide";

export const metadata = { title: "Help & feature guide" };

export default async function HelpPage() {
  const user = await requireRole("viewer");
  if (user instanceof Response) return null;
  return (
    <>
      <PageHeader
        title="Help & feature guide"
        subtitle="What each feature does, when to use it, and what changes when it is off."
        back={user.role === "admin" ? { href: "/admin", label: "Admin" } : { href: "/", label: "Library" }}
      />
      <HashHighlight offset="header" />
      <HelpGuide isAdmin={user.role === "admin"} />
    </>
  );
}
