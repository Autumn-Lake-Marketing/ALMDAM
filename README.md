# Asset Library

Internal library of facility photos and videos. Manual upload to Cloudinary,
grid and list views, substring search, and filters by facility, type, and source.

Stack: Next.js 16 (App Router) + TypeScript + Tailwind v4, Postgres on the
shared `shared-internal-tools` Supabase project, Cloudinary for files.
Deploy target: Vercel.

## Hosting: shared Supabase project, schema-isolated

This app lives in the `asset_library` schema of **shared-internal-tools**
(ref `<project-ref>`), the project that also hosts approval-portal
(`public`) and copy-library (`copy_library`). Isolation is the same pattern as
`copy_library`, enforced at the database level:

- All objects live under `asset_library`.
- The app connects as **`asset_library_app`**, a dedicated Postgres `LOGIN`
  role with explicit grants only inside `asset_library`:
  `SELECT` on `facilities`; `SELECT/INSERT/UPDATE` on `assets`;
  `SELECT/INSERT` on `descriptive_tags`; `SELECT/INSERT/DELETE` on
  `asset_descriptive_tags` (delete is join rows only, so review can replace
  a tag set); `SELECT/INSERT` on `ai_tags`; `SELECT/INSERT/DELETE` on
  `asset_ai_tags` (delete is join rows only, so staff can × an AI tag on
  Review or detail); `SELECT/INSERT/DELETE` on `asset_facilities` (same replace
  pattern for many-to-many facilities); `SELECT/INSERT` on `asset_versions`
  (append-only version stack);   `SELECT/INSERT/UPDATE` on `upload_links`
  (no DELETE); `SELECT/INSERT/DELETE` on `upload_link_facilities`;
  `SELECT/INSERT/DELETE` on `upload_link_collections`;
  `SELECT/INSERT/UPDATE` on `collections` (no DELETE); `SELECT/INSERT/DELETE`
  on `collection_assets` (membership + reorder); `SELECT/INSERT/UPDATE` on
  `collection_share_links` (revoke by `active=false`); `SELECT/INSERT/UPDATE`
  on `core_kits` (no DELETE); `SELECT/INSERT/DELETE` on `core_kit_variants`
  (join rows only; one asset belongs to at most one kit).
  No `DELETE` on assets/facilities/tags/upload_links/collections/share links/core kits, `TRUNCATE` revoked, no grants in
  `public` or any other schema, and `USAGE` on `public` revoked for this role.
- RLS is enabled on every table with policies scoped to `asset_library_app`
  that mirror the grants exactly.
- The app connects **directly to Postgres** (`pg` via the Supavisor
  transaction pooler, port 6543), never through PostgREST, so the schema is
  not reachable via the project's `anon` / `service_role` keys.

## Data model (`supabase/migrations/`)

| table                    | notes                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `facilities`             | `id`, unique `name`, `created_at`. Seeded with exactly 68 facilities incl. Corporate.   |
| `assets`                 | Identity row: `status` enum `pending\|approved\|restricted\|rejected`, `source` enum `manual\|upload_link\|approval_portal\|isaiah_approval`, uploaded/approved fields, nullable `upload_link_id` FK, `embedding vector(1536)` placeholder, timestamps, plus a **current-version snapshot** (`cloudinary_*`, filename, mime, size, nullable `content_sha256`, nullable `embedded_metadata` jsonb) and `current_version_id`. Soft reject stores `rejection_reason` / `rejected_at` / `rejected_by` (intake/review; uploader resubmits on the same link). Distinct from **restricted** (library visibility). `view_count` (default 0) increments when staff open asset detail or the fullscreen preview popup. Facilities are many-to-many via `asset_facilities` (not a column on this row). |
| `asset_versions`         | Child file versions. Each row is one Cloudinary file (`cloudinary_public_id` unique, url, filename, mime, size, nullable `content_sha256`, `version_number` per asset). New file = new row, not a new asset. Indexed on `content_sha256` for exact-duplicate lookup (not unique). |
| `descriptive_tags`       | Trimmed name, unique case-insensitively (`lower(name)`). User + upload-link tags. Visible chips. |
| `asset_descriptive_tags` | Composite PK join `(asset_id, descriptive_tag_id)`.                                     |
| `ai_tags`                | Trimmed name, unique case-insensitively (`lower(name)`). Rekognition / Google / Imagga vocabulary. Hidden from default chips (Review + detail More info only). |
| `asset_ai_tags`          | Composite PK join `(asset_id, ai_tag_id)` plus optional `confidence` (0–1). Persisted at ≥0.80 after merge (highest confidence per name, denylist dropped, top 10). × on Review or asset detail deletes the join row. |
| `asset_facilities`       | Composite PK join `(asset_id, facility_id)`. Zero or more facilities per asset. Library filter: ANY of the selected facilities (OR), ANDed with search / type / source / status. |
| `upload_links`           | Staff-created public drop URLs (`/u/[token]`). Name, active/paused, expiry, instructions, auto tags, require name/email, auto-approve, shared gallery, optional type/size/count caps, preset tags, `access_mode` (`open` default / `password` / `invite_only`), hashed `password_hash`, `invite_emails` allowlist, nullable `creator_id`, `core` (each drop batch becomes a Core kit). Collections are many-to-many via `upload_link_collections` (not a column on this row). |
| `upload_link_facilities` | Auto-applied facilities for assets created via a link.                                  |
| `upload_link_collections`| Auto-applied collections for assets created via a link. Attach to ALL selected collections on finalize. |
| `collections`            | Staff-curated named sets. `cover_asset_id` optional (UI falls back to first member thumb), `featured` (home hero list), optional `view_count`. |
| `collection_assets`      | Ordered membership `(collection_id, asset_id, position)`. Unique per collection+asset. Remove = delete join row (asset stays in the library). |
| `collection_share_links` | Public gallery URLs (`/c/[token]`). `access_mode` open\|password (hashed), `expires_at`, `allow_download`, `active`. Revoke by pausing (`active=false`). |
| `core_kits`              | Core Asset kit: display name, optional description/cover, `tintable` + `master_svg_asset_id` (unicolor generate from that SVG). |
| `core_kit_variants`      | Ordered uploaded variants `(kit_id, asset_id, label, position)`. Unique per asset (one kit). Generated tints are not stored. |
| `core_assets`            | One Branding logo: a layout inside a kit (Alice Manor · Stacked). Kit files point at it through `core_kit_variants.core_asset_id` (set by trigger). Page: `/branding/assets/[id]`. |
| `asset_creators`         | Who made a file (Creator): one or more per asset, an app user or a typed name. Set at upload ("Who made this?"); after upload only admins change it. Backfilled from `uploaded_by`. |
| `facility_details`       | Printed details for Core → Brand templates: display name, street, city, state, ZIP, website, main phone, fax, notes, `needs_review`, links to `facilities` and the Core facility kit. Admins edit on `/admin/facilities`. See CLAUDE.md "Brand templates". |
| `photo_releases`         | Signed photo release / consent: facility, `signed_on`, optional `expires_on`, `scopes` (`internal\|social\|print\|paid_ads`), notes, private signed-form metadata, `revoked_at/by/reason`, audit. Status (active/expired/revoked) is derived. See CLAUDE.md "Photo releases". |
| `photo_release_subjects` | People a release covers: name, `subject_type`, `is_minor`, `guardian_name`.             |
| `asset_releases`         | Asset ↔ release links with soft delete (`removed_at/by`). An expired or revoked linked release restricts the asset. |
| `review_privacy_checks`  | Append-only Review privacy checklist answers (who, when, intended uses) per asset version. |

Identity model: the `assets` row is the stable id used by `/assets/[id]`, library, and review. Descriptive tags, facilities, and status live on that identity (facilities via `asset_facilities`). AI tags live on `asset_ai_tags` and are not mixed into descriptive tags. File bytes live on `asset_versions`; the parent row keeps a snapshot of the current version so `/` and `/review` stay one row per asset (Canto/Bynder-style stack). An AFTER INSERT trigger writes version 1; later files are appended by the app (`addAssetVersion`) and the snapshot is overwritten. Core kits (`/core`) are a first-class family of those asset rows (variants with labels); generated Black/White/`#ff6800`/Maroon `#751c1b` tints are built at download time from the master SVG and are not extra asset rows.

`pgvector` is enabled (`extensions.vector`). The `embedding` column is a
placeholder only; nothing writes it.

Cloudinary folder convention: `asset-library/{facility_slug}/{asset_id}`,
where the slug is the lower-cased facility name with non-alphanumerics
collapsed to `-` (e.g. `Nella's` → `nella-s`). When an asset has multiple
facilities, the folder uses the first name in Corporate-pinned order; none
→ `unassigned`. Cloudinary is storage/CDN only — the UI embeds derivatives
and never navigates the user to Cloudinary.

## Writes

There is no user auth UI (same as copy-library). Upload and review writes
are currently ungated for anyone who can reach the URL. Real roles come later.

Uploads: the browser hashes each file (SHA-256 via Web Crypto) and POSTs hashes
and filenames to `/api/upload/duplicates` before asking Cloudinary for a
signature (public drop sends cookies with that request). Staff `/upload`
matches against the whole library (any status: pending, approved, restricted, rejected).
A hash hit shows the existing asset preview, a status chip, and **Upload anyway**
| **Skip this file** | **Add as new version**. Skip this file skips only that
file in a multi-file batch. If hash finds nothing, a case-insensitive exact
filename match in the same scope still warns (**Same filename — may be a
duplicate**); hash remains primary when present. Public `/u/[token]` shows a
duplicate dialog only when `shared_gallery` is on, scoped to that
`upload_link_id`, with **Upload anyway** | **Skip this file** (no Add as
version). Pre-migration rows with a null hash will not hash-match until
re-uploaded; filename fallback covers those. Then the browser POSTs remaining
files directly to Cloudinary (2 at a time), records rows via `/api/upload`
(server re-fetches the uploaded bytes and re-verifies the hash, so new pending
uploads always store `content_sha256`), and redirects to `/review`. Image uploads read EXIF/IPTC/XMP on the server from
the same bytes used to verify `content_sha256`. Useful fields (capture date,
camera, title, description, keywords) are stored on `assets.embedded_metadata`.
If the uploader left tags empty, keywords are applied as descriptive tags;
user-entered tags are never overwritten. Asset detail and Review show a small
**From file** readout when anything useful was present. Image
uploads do not request Cloudinary categorization add-ons. Tags already stored on
`asset_ai_tags` stay. New text analysis runs after the finalize response via
`after()` — the browser does not wait. Review shows quiet AI chips with ×;
home, library grid, collections, and public galleries keep them hidden. Search
still OR-matches AI tags.

Outside upload links (`/admin/links`; `/links` redirects there): staff create a named drop URL (`/u/[token]`). Core
fields are name, expiry, active, instructions, auto facilities, and auto tags.
Advanced: access mode (open / password / invite-only), password (stored hashed),
invite email allowlist, require name/email, auto-approve (off by default), shared
gallery, optional file type/size/count caps, optional preset tag list, optional
collections (multi-select) to attach uploads to, optional **Core** flag (each drop
batch is recorded as a Core Asset kit with guessed variant labels). Public
visitors upload through the link; password and invite-only links prompt before
the drop (browser session cookie after unlock; no magic-link email is sent).
The public page always shows Advanced options for optional name/email, facilities,
and tags (preset chips are optional). The server applies link defaults and sets
`source=upload_link`. Status is
`pending` unless auto-approve is on (`approved`).
Paused or expired tokens show:
"This link no longer works. Please reach out to the person who sent it for a new
one." Shared gallery (if on) lists thumbs for that link only, after unlock,
and enables the public duplicate check against files already uploaded via that
link (any status, including pending; cookies included on lookup). Soft-rejected
items always appear on the same `/u/[token]` page (even if shared gallery is off)
with the reject reason and a replace-file control; resubmit writes a new version
on that asset and returns status to `pending` (staff re-approve). Auto-tags
apply on the asset; there is no folder tree. Advanced also has an optional
multi-select of collections: uploads attach to all selected collections on finalize.

Collections (`/collections`, schema tables `collections`): staff list/create/edit named sets. Old `/libraries` URLs redirect here. Core create
fields are name and optional cover; description and featured live under
Advanced. Detail holds an ordered asset grid (add from library search, remove
without deleting the asset, drag or Up/Down to reorder), gallery links
(`open` or hashed `password`, optional expiry, optional ZIP at `/c/[token]`),
and share links (`full` or `watermarked` at `/s/[token]`). Staff can download a ZIP of the
current files.

Core Assets (`/core`): kits of labeled logo/wordmark variants. Staff **Upload
Core Asset** (`/core/new`) takes a name, multiple files in one drop, per-file
variant labels (`multicolor`, `black`, `white`, `orange`, `master_svg`, or
custom), and an optional master SVG + tintable. Files stay pending Review unless
the auto-approve path applies. Review and asset detail can **Promote to Core**
(new kit) or **Attach** to an existing kit. The kit page Download builder is
variant → size (named presets Favicon 32 / App icon 512 / App icon large 1024 /
Social 1080 / Web large 2000 / Original; unnamed 128 / 256 / 640 / 1600;
freeform width px with height from AR) → format (PNG, JPEG, SVG when the source
is SVG). Tintable kits add generated Black `#000000`, White `#FFFFFF`,
Autumn Lake Orange `#ff6800`, and Maroon `#751c1b` from the master SVG (unicolor flatten, then
rasterize). Same staff gate as the rest of the library; no Brandguide/DAT.

Review (`/review`): edit facilities and descriptive tags (per row or bulk-apply
to a multi-select), then Approve / Restrict / Reject. Approve sets `approved_at` /
`approved_by` and clears any soft-reject fields. Restrict sets `restricted` and
clears approve + reject fields — it is **library visibility**, not a send-back.
Reject (soft) requires a reason, sets `rejected`, and shows that reason to the
uploader on the same public link so they can resubmit a new version. Review lists
`pending` and `rejected`. The library at `/` defaults to approved
only; staff can opt in to also show Restricted. Pending and rejected never appear on `/`.
Library layout (search and filters phase 3; full rules in CLAUDE.md, "Library search and
filters"): a thin Type row (`All | Images | Videos | Docs | Branding kits`, with counts) above
the search bar; the search bar shows up to three typed-ahead suggestions under it (only after
typing, pushing the gallery down); a compact filter panel on the left (Facility, Creator,
Status; collapsed by default, a count badge on active groups); removable chips and one
Clear filters above the grid. There are no sort controls: results are ranked by the server
(`lib/search-ranking-rules.ts`). Keyword search is a case-insensitive substring on filename,
descriptive tags, AI tags, or facility name (smart search adds meaning when it is on), ANDed with
the filters. Facility and Creator multi-selects match **ANY** of the selected values. Branding
kit files never appear one by one: a search shows one Branding card per logo (Viewers and up),
and Approvers also see matching collection cards. Changing the words or filters updates the
grid in place (`history.pushState` / `replaceState` + `/api/library`); the URL still updates for
sharing. Default view is grid; list is optional.

Asset detail (`/assets/[id]`): purpose-sized Cloudinary preview (~1600 long
edge, named transform `t_almdam_detail`), click-to-fullscreen loads a larger
on-demand derivative in-app (never navigates to Cloudinary). Opening the page
or that popup increments `view_count`. The page also has metadata, edit
facilities and descriptive tags (same enrichment fields as review; tags are
Enter-to-chip), **More info** AI tags (Rekognition; × removes the join row),
and upload a new file as a new version of that asset (if the asset is
soft-rejected, that version returns it to pending Review). Default chips on home
(list), Review enrichment, collections, and public galleries show descriptive
tags only — never AI tags. Version history is listed on the page; library and review continue to show the current
version only. Grid/review thumbs use `t_almdam_grid` (~w_400). Both named
transforms are created in Cloudinary and warmed as eager derivatives on upload
and version upload. Existing assets first-hit generate; no batch job.

## Applying the migration

The migration files need to be applied to the live project as `postgres`
(schema/role/extension creation), e.g. via the Supabase SQL editor, the
Supabase MCP `apply_migration`, or `supabase db push` after `supabase login`
and `supabase link --project-ref <project-ref>`. Apply in order:

1. `supabase/migrations/20260909000000_create_asset_library_schema.sql`
2. `supabase/migrations/20260909000001_seed_facilities.sql`
3. `supabase/migrations/20260910000000_make_facility_optional.sql`
4. `supabase/migrations/20260910000001_grant_delete_asset_descriptive_tags.sql`
5. `supabase/migrations/20260910000002_asset_versions.sql`
6. `supabase/migrations/20260910000003_asset_facilities.sql`
   Backfills `asset_facilities` from `assets.facility_id`, then drops `facility_id`.
   Apply this with (or immediately before) the app deploy that reads the join table.
7. `supabase/migrations/20260914000000_upload_links.sql`
   Adds `upload_links`, `upload_link_facilities`, and `assets.upload_link_id`.
   Apply this with (or immediately before) the app deploy that reads upload links.
8. `supabase/migrations/20260914000001_upload_link_access.sql`
   Adds `access_mode`, `password_hash`, and `invite_emails` on `upload_links`.
   Apply this with (or immediately before) the app deploy that reads those columns.
9. `supabase/migrations/20260914000002_content_sha256.sql`
   Adds nullable `content_sha256` on `assets` and `asset_versions`, a non-unique
   lookup index, and copies the hash onto v1 in the insert trigger. Existing
   rows stay null. Apply this with (or immediately before) the app deploy that
   reads those columns. Do not unique-constrain the hash (Continue / Add as
   version must remain allowed).
10. `supabase/migrations/20260914000003_collections.sql`
    Adds `collections`, `collection_assets`, `collection_share_links`,
    `assets.view_count`, and `upload_links.collection_id`. Apply this with
    (or immediately before) the app deploy that reads collections. Do not apply
    from the agent.
11. `supabase/migrations/20260914000004_upload_link_collections.sql`
    Creates `upload_link_collections`, backfills from `upload_links.collection_id`,
    then drops `collection_id`. Apply this with (or immediately before) the app
    deploy that reads the join table. Do not apply from the agent.
12. `supabase/migrations/20260915000000_ai_tags.sql`
    Creates `ai_tags` and `asset_ai_tags` (auto-tag store, separate from
    descriptive tags). Apply this with (or immediately before) the app deploy
    that reads those tables. Do not apply from the agent. No further migration
    for the 0.80 / three-engine polish — existing columns are reused.
13. `supabase/migrations/20260915000001_core_kits.sql`
    Creates `core_kits` and `core_kit_variants`, adds `upload_links.core`.
    Apply this with (or immediately before) the app deploy that reads Core kits.
    Do not apply from the agent.
14. `supabase/migrations/20260915000002_set_updated_at_non_assets.sql`
    Nests the assets `view_count` short-circuit in `set_updated_at` so
    `core_kits` / `upload_links` UPDATEs work (needed for cover backfill).
    Idempotent `CREATE OR REPLACE`. Applied live with the Corporate cover
    backfill; re-apply is safe.
15. `supabase/migrations/20260916000000_soft_reject_and_embedded_metadata.sql`
    Adds enum value `rejected`, plus `rejection_reason` / `rejected_at` /
    `rejected_by` / `embedded_metadata` on `assets`. Apply this with (or
    immediately before) the app deploy that reads those columns. Do not apply
    from the agent. No extra grants (`asset_library_app` already has UPDATE
    on assets).
16. `supabase/migrations/20261005120000_photo_releases.sql`
    Phase: Photo releases. Apply after `20261004000000_asset_source_dropbox.sql`
    and `20261005000000_auth_users_roles.sql`. Adds `photo_releases`,
    `photo_release_subjects`, `asset_releases`, `review_privacy_checks`,
    `assets.restriction_reason` / `restricted_at` / `restricted_by`, and the
    private Storage bucket `photo-releases`. Do not apply from the agent.

Then set the role password out-of-band (never committed):

```sql
alter role asset_library_app with password '<generate one>';
```

Verify:

```sql
select count(*) from asset_library.facilities;                        -- 68
select extname from pg_extension where extname = 'vector';            -- vector
select table_name from information_schema.tables
 where table_schema = 'asset_library' order by 1;                     -- 16 tables
select format_type(atttypid, atttypmod) from pg_attribute
 where attrelid = 'asset_library.assets'::regclass
   and attname = 'embedding';                                         -- extensions.vector(1536)
select attname from pg_attribute
 where attrelid = 'asset_library.asset_versions'::regclass
   and attname = 'content_sha256' and not attisdropped;               -- content_sha256
select enumlabel from pg_enum e
  join pg_type t on t.oid = e.enumtypid
 where t.typname = 'asset_status' and t.typnamespace = 'asset_library'::regnamespace
 order by e.enumsortorder;
  -- pending, approved, restricted, rejected
select attname from pg_attribute
 where attrelid = 'asset_library.assets'::regclass
   and attname in ('rejection_reason', 'embedded_metadata') and not attisdropped;
select table_name, string_agg(privilege_type, ',' order by 1)
  from information_schema.role_table_grants
 where grantee = 'asset_library_app' group by 1 order by 1;
```

## Local development

```bash
cp .env.example .env.local   # fill in DATABASE_URL and Cloudinary
npm install
npm run dev
```

`DATABASE_SSL=false` may be set in `.env.local` when pointing at a local
Postgres without TLS (used for verifying the migration in Docker).

## Core folder import

Historical bulk import of the `Corporate Logos/` and `Facility Logos/` tree
into Core kits (the owner's Mac: `Desktop/ALMDAM-Core-Import`, ~3059 files). The
Cloud Agent does **not** run the 2GB import. Director runs this locally after
merge + deploy, with `.env.local` filled.

Requires the same env as the app (`DATABASE_URL` + Cloudinary keys in
`.env.local`). Status is **approved**. Kits are reused by case-insensitive
name; a file whose SHA-256 already belongs to a Core kit is skipped.

```bash
# Dry-run (default) — prints kits/variants, no uploads or DB writes
npm run import:core -- --dry-run "$HOME/Desktop/ALMDAM-Core-Import" --only=corporate

# Apply. Corporate-first, then facilities:
npm run import:core -- --apply "$HOME/Desktop/ALMDAM-Core-Import" --only=corporate
npm run import:core -- --apply "$HOME/Desktop/ALMDAM-Core-Import" --only=facility

# Tiny in-repo fixture (no Mac folder needed)
npm run import:core -- --dry-run scripts/fixtures/core-import --only=corporate
```

Include: layout kits under Corporate Logos; per-facility kits; **Digital Logos**
subfolders; Maroon when present. Skip: Logo Templates, All Facilities, Outliers
packs, `.idlk`/junk, CMYK/PMS/RGB color-space folders, JPG when a PNG exists
for the same stem; Digital PDF when a PNG exists (PNG is primary); keep PDF as
a Print variant when there is no PNG.

Mapping: `Corporate Logos/<Layout>/…` → kit `Corporate · <Layout>`;
`Facility Logos/<Facility>/…` → kit `Facility · <Facility>`. Variant labels
use color folders (`Black`, `Maroon`, …), `Digital · …` from Digital Logos,
and orientation from the filename when present (`Horizontal · Black`).

See `scripts/import-core-folder.ts` for the same run command in the file header.

## Environment variables

| name                        | purpose                                                             |
| --------------------------- | ------------------------------------------------------------------- |
| `DATABASE_URL`              | Postgres connection string as `asset_library_app` via the pooler    |
| `CLOUDINARY_CLOUD_NAME`     | Cloudinary cloud                                                    |
| `CLOUDINARY_API_KEY`        | Cloudinary API key (server only; also returned in upload signatures) |
| `CLOUDINARY_API_SECRET`     | Cloudinary API secret (server only)                                 |
| `NEXT_PUBLIC_DROPBOX_APP_KEY` | Dropbox app key (Chooser JS + OAuth client id). Public. Rebuild after changing. |
| `DROPBOX_APP_SECRET`        | Dropbox app secret (server). OAuth code exchange for the Extension. |
| `DROPBOX_ACCESS_TOKEN`      | Optional. App Console generated token for the app owner's Extension tests without OAuth. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only. Reads and writes signed release forms in the private `photo-releases` bucket. Never `NEXT_PUBLIC_`. |
| `CRON_SECRET`               | Bearer secret Vercel Cron sends to `/api/cron/photo-releases`. Unset → the cron returns 503. |
| `CHROME_PATH`               | Local only, optional. Chrome or Chromium binary for brand template PDF/PNG downloads when it is not in a usual place. Vercel uses `@sparticuz/chromium`. |

Secrets live in `.env.local` / Vercel project env only. `.env.example` is the
template. Do not commit real Dropbox or Cloudinary secrets.

## Dropbox import (Chooser + Extension)

Staff can pull files from Dropbox into the same pending Review pipeline as a
local `/upload` (duplicate check, facilities/tags from the form, Cloudinary
storage). Chooser and Extension inserts set `source` to `dropbox`. That needs
`supabase/migrations/20261004000000_asset_source_dropbox.sql` applied by the
Director before those inserts succeed. Empty **Uploaded by** is stored as
`Dropbox`. Public `/u` Dropbox is not in this pass. Native Finder / Explorer
shell extensions are **not** built.

Team Dropbox (team folders and the team space) is included. `files/download`
sends `Dropbox-API-Path-Root` when `users/get_current_account` reports a root
namespace that differs from the member's home namespace. Personal accounts
send no path-root header. A `path/not_found` response with the header is
retried once against the home namespace. Chooser direct links are fetched as
plain URLs and do not use that header; an id fallback uses the same download
helper.

### 1. Create the Dropbox app

1. Open [Dropbox App Console](https://www.dropbox.com/developers/apps) → Create app.
2. Scoped access, **Full Dropbox** (Extensions need this; Chooser-only would not be enough).
3. Permissions tab — enable at least:
   - `files.content.read`
   - `files.metadata.read`
   - `account_info.read`
4. Copy the **App key** and **App secret** into Vercel / `.env.local` as
   `NEXT_PUBLIC_DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET`. Do not invent values.

### 2. Chooser (in-app, `/upload`)

Settings tab:

- **Chooser / Saver / Embed**: allow Chooser.
- **Chooser domains**: `dam.autumnlakemarketing.com` and `localhost` (and any preview host).
  Keep `assets.autumnlakemarketing.com` and `almdam.vercel.app` while the previous addresses still work.
- Enable **Direct links** (Chooser `linkType: "direct"`; links expire in ~4 hours and are fetched immediately on the server).

On staff `/upload`, the **Dropbox** control opens Chooser with **multi-select**.
The server fetches bytes (direct link, or API download if a token is present),
uploads to Cloudinary, and inserts pending assets.

### 3. Extension “Send to ALMDAM” (dropbox.com Open / Share)

Dropbox documents this in the [Extensions guide](https://developers.dropbox.com/extensions-guide).
Users must start OAuth **from ALMDAM** (Connect Dropbox on `/upload` or
`/dropbox/extension`) before the item appears in their Open/Share menus,
except while Visibility is **Only me** for the app owner.

Settings → Extensions → Add:

| field | value |
| --- | --- |
| Extension URI | `https://dam.autumnlakemarketing.com/dropbox/extension` |
| Purpose | **Sharing/Sending files** (Share menu). Also add a second Extension with **Opening/Editing files** if you want it under Open. |
| Supported file types | Leave broad, or list extensions you care about (`png,jpg,jpeg,gif,webp,pdf,mp4,mov,…`) |
| Max file size (MB) | `50` (matches staff upload) |
| Visibility | **Only me** until verified, then uncheck so connected users see it |

OAuth redirect URIs (Settings):

- `https://dam.autumnlakemarketing.com/api/dropbox/oauth/callback`
- `https://assets.autumnlakemarketing.com/api/dropbox/oauth/callback` (keep while the previous address still works)
- `https://almdam.vercel.app/api/dropbox/oauth/callback` (keep while the previous address still works)
- `http://localhost:3000/api/dropbox/oauth/callback`

Dropbox redirects to the Extension URI with `file_id` (and `require_role=work|personal`).
That page calls the same `POST /api/upload/dropbox` backend as Chooser.

Optional: set `DROPBOX_ACCESS_TOKEN` to an App Console generated token so the
app owner can test the Extension without the OAuth cookie. Prefer OAuth for
anyone else's Dropbox files.

After env changes, **redeploy** (the Chooser key is `NEXT_PUBLIC_`).

### Not built

- Native Finder / Explorer shell extensions (OS installers).
- Folder watch / sync.
- Public `/u` Dropbox Chooser.

## Out of scope for this cut

Facial recognition / celebrity detection, video/docs tagging, library backfill,
Admin confidence slider, structural tags / tag hierarchy, Miller columns,
notify, portal/Isaiah adapters, approval routing, semantic search, generating
embeddings, perceptual / similar-image duplicate detection, Brandguide CMS,
DAT/omnichannel URLs, unlockable crop, print DPI/CMYK, free color picker.
