import Link from "next/link";
import { Suspense } from "react";
import { Upload } from "lucide-react";
import { accessStamp, requireRole } from "@/lib/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PATHNAME_HEADER, SET_PASSWORD_PATH } from "@/lib/auth-rules";
import { hasRole, type AppRole } from "@/lib/auth-rules";
import { can, type Capability } from "@/lib/access-grant-rules";
import { reachesCollections } from "@/lib/collection-access-rules";
import { assetRequestsEnabled, getFeatureFlags, keyboardNavigationEnabled, notificationsEnabled, staffNavHrefEnabled } from "@/lib/feature-flags";
import { countNewAssetRequests } from "@/lib/asset-requests";
import { countAssetsAwaitingReview } from "@/lib/review-count";
import { BrandMark } from "@/app/components/ui/BrandMark";
import { KeyboardShortcuts } from "@/app/components/ui/KeyboardShortcuts";
import { AccountMenu } from "@/app/components/ui/AccountMenu";
import { ToastHost } from "@/app/components/ui/ToastHost";
import { StaffNav } from "@/app/components/ui/StaffNav";
import { NotificationBell } from "@/app/components/NotificationBell";
import { HeaderSearch } from "@/app/components/ui/HeaderSearch";
import { NavProgress } from "@/app/components/ui/NavProgress";
import { PageHydrated } from "@/app/components/ui/KeepPreviousPage";
import { ServerClock } from "@/app/components/ui/QuietRefresh";
import { AccessWatcher } from "@/app/components/ui/AccessWatcher";
import { AccessProvider } from "@/app/components/ui/AccessContext";
import { UploadLink } from "@/app/components/ui/UploadLink";
import { WorkMenu } from "@/app/components/ui/WorkMenu";
import { staffWorkNav } from "@/lib/work-menu-rules";
import { early } from "@/lib/early";
import { headerUsername } from "@/lib/account-name";
import { serverNow } from "@/lib/server-time";
import { displayNamesReady } from "@/lib/display-names";
import { needsDisplayName } from "@/lib/display-name-rules";
import { DisplayNameForm } from "@/app/components/DisplayNameForm";
import { saveOwnDisplayNameAction } from "@/app/(staff)/account/actions";

/**
 * Tabs follow what the person can do right now: a role (`min`) or, for the grantable parts, a
 * capability (role default plus access grants, minus ones taken away). Collections also shows for
 * someone an admin added to at least one collection. Since Nov 10, 2026 the row is Library,
 * Branding, and Collections; for admins Review, Requests, Releases, and Admin are in the Work menu at
 * the end of the row, and everyone else gets the work pages they can open as tabs after Collections
 * (`staffWorkNav` in lib/work-menu-rules.ts), with the same rules and the queue counts.
 */
const NAV: { href: string; label: string; min?: AppRole; capability?: Capability; primary?: boolean }[] = [
  { href: "/", label: "Library", min: "guest" },
  { href: "/branding", label: "Branding", min: "viewer" },
  { href: "/collections", label: "Collections", capability: "collections" },
  { href: "/upload", label: "Upload", capability: "upload", primary: true },
];

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  // The badge counts start with the sign-in check; they are shown only to people with the queue.
  const requestCount = early(countNewAssetRequests());
  const reviewCount = early(countAssetsAwaitingReview());
  const namesReady = early(displayNamesReady());
  const [user, flags] = await Promise.all([requireRole("guest", { allowSetPasswordOnly: true }), getFeatureFlags()]);
  if (user instanceof Response) return null;
  // Signed in from an emailed link (reset, invite, first time): only the set-password page works,
  // so show just that page, with no header, nav, search, bell, or access watcher calling APIs.
  if (user.setPasswordOnly) {
    // Every page refuses it on its own; this also covers section layouts that show a notice
    // without rendering their page (a module turned off).
    if ((await headers()).get(PATHNAME_HEADER) !== SET_PASSWORD_PATH) redirect(SET_PASSWORD_PATH);
    return (
      <>
        <ToastHost />
        <main className="mx-auto max-w-[90rem] px-4 py-6 sm:px-6 lg:py-8">{children}</main>
      </>
    );
  }
  const [requestBadge, reviewBadge] = await Promise.all([
    assetRequestsEnabled(flags) && can(user, "requests") ? requestCount : Promise.resolve(0),
    can(user, "review_queue") ? reviewCount : Promise.resolve(0),
  ]);
  const visible = NAV.filter(
    (item) =>
      // Collections also shows for people an admin added to a collection (lib/collection-access-rules.ts).
      (item.capability === "collections"
        ? reachesCollections(user)
        : item.capability
          ? can(user, item.capability)
          : hasRole(user.role, item.min ?? "admin")) && staffNavHrefEnabled(item.href, flags),
  );
  const upload = visible.find((item) => item.primary);
  // Bento's Work menu (redesign mix) for admins; everyone else gets those links as tabs.
  const work = staffWorkNav(user, flags, { review: reviewBadge, requests: requestBadge });
  const tabs = [
    ...visible.filter((item) => !item.primary).map(({ href, label }) => ({ href, label })),
    ...work.tabs.map(({ href, label, badge, badgeLabel }) => ({ href, label, badge, badgeLabel })),
  ];
  // Everyone sets the name they go by before using the app (Review page fixes, item 11). Until then
  // every staff page shows this form instead; the header and nav stay.
  const askForName = needsDisplayName(user.displayName, await namesReady);

  return (
    <>
      <Suspense fallback={null}>
        <NavProgress />
      </Suspense>
      <PageHydrated />
      <ServerClock now={serverNow()} />
      <AccessWatcher stamp={accessStamp(user)} />
      <KeyboardShortcuts navigationEnabled={keyboardNavigationEnabled(flags)} />
      <ToastHost />
      {/* Atrium's warm glass header: logo, search, Upload, bell, account; the page tabs (Library,
          Branding, Collections, then a non-admin's work pages) as pills below, with the admins' Work
          menu (Review, Requests, Admin, …) at the end of that row. */}
      <header className="site-header sticky top-0 z-30">
        <div className="header-bar">
          <div className="mx-auto flex h-14 max-w-[90rem] items-center gap-3 px-4 sm:px-6">
            <Link href="/" prefetch={true} className="flex h-14 shrink-0 items-center" aria-label="Autumn Lake Healthcare, Library">
              {/* The real logos: two-color on the light header, the light lettering in dark mode. */}
              <BrandMark className="brand-on-light h-8 w-auto" />
              <BrandMark onDark className="brand-on-dark h-8 w-auto" />
            </Link>
            {/* Search the Library from any page; the Library keeps its own full search bar (item 12). */}
            <div className="flex min-w-0 flex-1 justify-center px-2 lg:px-6">
              <HeaderSearch />
            </div>
            <div className="ml-auto flex h-14 items-center gap-2 sm:gap-3">
              {upload ? (
                <UploadLink href={upload.href} className="btn btn-primary upload-cta header-upload">
                  <span className="upload-cta-icon" aria-hidden>
                    <Upload />
                  </span>
                  {upload.label}
                </UploadLink>
              ) : null}
              {notificationsEnabled(flags) ? <NotificationBell userId={user.id} reviewQueue={can(user, "review_queue")} /> : null}
              <AccountMenu username={headerUsername(user.email, user.displayName)} email={user.email} role={user.role} />
            </div>
          </div>
        </div>
        <div className="staff-tabs-bar">
          <div className="mx-auto flex h-12 max-w-[90rem] items-center gap-2 px-4 sm:px-6">
            <StaffNav items={tabs} />
            {work.groups.length > 0 ? <WorkMenu groups={work.groups} /> : null}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[90rem] px-4 py-6 sm:px-6 lg:py-8">
        {askForName ? (
          <section className="card card-section mx-auto max-w-xl space-y-4" aria-labelledby="welcome-name-heading">
            <div className="space-y-1">
              <h1 id="welcome-name-heading" className="text-xl font-bold text-secondary">
                What should we call you?
              </h1>
              <p className="text-sm text-ink-muted">
                Before you start, add the name people know you by. It shows in the header and on files you made, instead of your
                email. You can change it later on your Account page.
              </p>
            </div>
            <DisplayNameForm action={saveOwnDisplayNameAction} initial="" submitLabel="Save and continue" hint={null} />
          </section>
        ) : (
          <AccessProvider access={{ role: user.role, capabilities: user.capabilities }}>{children}</AccessProvider>
        )}
      </main>
    </>
  );
}
