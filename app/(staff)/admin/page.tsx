import Link from "next/link";
import {
  BarChart3,
  Building2,
  FolderInput,
  KeyRound,
  Link2,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles,
  Upload,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { requireRole } from "@/lib/auth";
import {
  activityLogEnabled,
  analyticsEnabled,
  coreAssetsEnabled,
  embedLinksEnabled,
  getFeatureFlags,
  publicUploadLinksEnabled,
  staffNavHrefEnabled,
} from "@/lib/feature-flags";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { WorkShortcuts } from "@/app/components/ui/WorkShortcuts";
import { loadWorkShortcuts } from "@/lib/work-menu";

export const metadata = { title: "Admin" };

const TILES: {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
  show: (flags: Awaited<ReturnType<typeof getFeatureFlags>>) => boolean;
}[] = [
  {
    href: "/settings",
    label: "Settings",
    description: "Who can sign in, and which features are on.",
    icon: Settings,
    show: () => true,
  },
  {
    href: "/admin/access",
    label: "Access",
    description: "Give one person more, or less, than their role, without changing the role.",
    icon: KeyRound,
    show: () => true,
  },
  {
    href: "/admin/creators",
    label: "Creator names",
    description: "Names typed into “Who made this?” that belong to someone with an account. Link them so each person is listed once.",
    icon: UserCheck,
    show: () => true,
  },
  {
    href: "/analytics",
    label: "Analytics",
    description: "Downloads, searches, and people.",
    icon: BarChart3,
    show: (flags) => analyticsEnabled(flags) && staffNavHrefEnabled("/analytics", flags),
  },
  {
    href: "/activity",
    label: "Activity",
    description: "Who changed what, newest first.",
    icon: ScrollText,
    show: (flags) => activityLogEnabled(flags) && staffNavHrefEnabled("/activity", flags),
  },
  {
    href: "/embeds",
    label: "Embed links",
    description: "Images placed on a website, and how to switch one off.",
    icon: Link2,
    show: (flags) => embedLinksEnabled(flags) && staffNavHrefEnabled("/embeds", flags),
  },
  {
    href: "/admin/branding-import",
    label: "Import branding logos",
    description: "Bring Corporate and Facility logos in from a Dropbox folder.",
    icon: FolderInput,
    show: () => true,
  },
  {
    href: "/admin/facilities",
    label: "Facility details",
    description: "Addresses and websites printed on brand templates, and each facility's logo kit.",
    icon: Building2,
    show: (flags) => coreAssetsEnabled(flags),
  },
  {
    href: "/admin/links",
    label: "Outside upload links",
    description: "Links for people outside the company to upload files.",
    icon: Upload,
    show: (flags) => publicUploadLinksEnabled(flags) && staffNavHrefEnabled("/admin/links", flags),
  },
  {
    href: "/help",
    label: "Help & feature guide",
    description: "What each feature does, and what happens when it is off.",
    icon: ShieldCheck,
    show: () => true,
  },
];

export default async function AdminPage() {
  const [user, flags] = await Promise.all([requireRole("admin"), getFeatureFlags()]);
  if (user instanceof Response) return null;
  const tiles = TILES.filter((tile) => tile.show(flags));
  // The common work pages as quick jumps (redesign mix); the tiles below stay the full Admin hub.
  const work = await loadWorkShortcuts(user, flags);
  const shortcuts = [
    { href: "/settings/users", label: "Users", icon: Settings, show: true },
    { href: "/settings/ai", label: "AI status", icon: Sparkles, show: true },
  ].filter((item) => item.show);

  return (
    <>
      <PageHeader title="Admin" subtitle="Settings, reports, and the feature guide." />
      <WorkShortcuts links={work} />
      {/* Wall's hub tiles: icon on top, title, one quiet line. */}
      <ul className="hub-grid">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <li key={tile.href}>
              <Link href={tile.href} prefetch={true} className="hub-tile">
                <Icon aria-hidden />
                <span className="hub-tile-title">{tile.label}</span>
                <span className="hub-tile-text">{tile.description}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <section className="mt-8">
        <h2 className="eyebrow">Shortcuts</h2>
        <ul className="mt-2 flex flex-wrap gap-2">
          {shortcuts.map((item) => (
            <li key={item.href}>
              <Link href={item.href} prefetch={true} className="btn btn-secondary btn-sm">
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
