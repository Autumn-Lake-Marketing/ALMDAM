# Scripts

Run from the repo root with the production env vars in `.env.local` (or exported). Each script
prints counts only: no keys, paths, or file names.

| Command | What it does |
| --- | --- |
| `npm run import:core` | Core kit import from a local folder. |
| `npm run backfill:covers` | Core kit cover images. |
| `npm run backfill:ai-tags -- --ai-only [--limit N]` | One text-analysis and embedding batch. |
| `npm run backfill:ai-tags-from-reading -- [--apply] [--limit N]` | AI tags from finished image readings, for files that have none (dry run by default). |
| `npm run backfill:originals -- [--dry-run] [--limit N]` | Copies originals from Supabase Storage into Cloudflare R2. |
| `npm run bench:media [-- --runs N] [-- --asset <id>]` | Image engine cold vs warm timings (synthetic files, or one real R2 file). |
| `npm run prebuild:core-palette -- [--apply] [--asset <id>] [--r2-key <key>]` | Makes and stores the full-size 8-bit copy Branding recolours from, for Branding kit PNGs over 40 MP (dry run by default; idempotent). Run after a deploy that bumps `ENGINE_VERSION` and after a Branding import. |

## AI tags from image readings

Nothing wrote AI tags between Oct 11, 2026 (Cloudinary auto-tagging stopped) and the Review page
fixes, while the image reading kept storing 10–15 keywords per file in `asset_ai_analysis`. New
readings now write their keywords as AI tags themselves (`lib/ai-tag-sync.ts`). Run this once after
deploying to give files read in between their AI tags:

    npm run backfill:ai-tags-from-reading                    # dry run: prints how many files
    npm run backfill:ai-tags-from-reading -- --apply         # writes up to 500 files
    npm run backfill:ai-tags-from-reading -- --apply --limit 2000

Only files with a finished reading, keywords, and no AI tags at all are touched; files that already
have AI tags (older Cloudinary tags, or a newer reading) are left alone. Running it again picks up
where it stopped. It never runs on its own and is not a migration.

## Supabase → R2 originals backfill

Files over the Cloudinary limit uploaded before Cloudflare phase 1 keep their original in the
Supabase Storage bucket `asset-originals` (`original_storage = 'supabase'`). The backfill moves
them to R2:

1. Apply `supabase/migrations/20261012160000_r2_originals.sql` first (it marks those rows
   `'supabase'` and lets the app role rewrite the two original columns on `asset_versions`).
2. `npm run backfill:originals -- --dry-run` prints how many are left.
3. `npm run backfill:originals` copies them one at a time: stream from a short-lived Supabase
   signed URL into an R2 multipart upload (64 MB parts), check the size with HeadObject, then
   flip every asset and version row that points at the old path to `original_storage = 'r2'`
   with the new key, in one transaction.

Needs `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, and `R2_BUCKET`.

It is idempotent and resumable. Only rows still marked `'supabase'` are picked. The R2 key is
derived from the old path (`originals/<same upload id>/<uuid from a hash of the path>`), so a
rerun after a crash finds the copy it already made (same size) and only flips the rows. A file
that fails is reported and left on Supabase; run the command again later.

Admins can do the same from Settings → Integrations → Cloudflare R2 (**Copy older originals**,
`POST /api/admin/originals-backfill`), which copies one batch of about four minutes per click.

The Supabase objects are not deleted. Removing them (and later the bucket) is a separate
cleanup once every row reads `'r2'`.

## Cloudinary → R2 originals backfill (deleted)

The Cloudinary → R2 copy (`npm run backfill:cloudinary-originals` and the `copy_originals_to_r2`
AI tool) and the image engine ↔ Cloudinary comparison (`npm run check:media-parity` and the
`check_media_parity` AI tool) were deleted on Nov 22, 2026, with the Cloudinary signing check
(`npm run check:signing`). Cloudinary is retired; their stored history (audit rows, parity report
tables) stays in the database. Deleting a file still removes the R2 key that copy wrote for each
version (`backfillKeyFor` in `lib/r2-originals-rules.ts`).

## One-time review-queue cleanup

`npm run cleanup:review-queue` lists every file waiting for review (status `pending`, stored copies not already deleted) except the 2 most recently uploaded. It reads inside a READ ONLY transaction and changes nothing. `-- --out preview.md` also writes the list as Markdown (asset id, file name, uploader, upload time in UTC, and which stores hold copies; never keys or paths).

`npm run cleanup:review-queue -- --apply --expect N` does the delete. `N` must equal the count the dry run printed (`CLEANUP COUNT: N`), or it refuses. For each file it does what an admin delete does (`deleteAssetStoredCopies` in `lib/asset-delete.ts`): lock the row and re-check it is still pending, not in a Core kit, and not a `core-folder-import` row; archive it; delete every stored copy for every version (Cloudflare R2 or Supabase Storage original, and every engine copy in R2); then set `purged_at` and write `asset.delete` to Activity as `system:review-queue-cleanup`. A copy that fails leaves the file archived but not marked deleted; run it again to retry. Needs `DATABASE_URL`, the `R2_*` vars, and `SUPABASE_SERVICE_ROLE_KEY`. No migration.

## Image engine checks

`npm run bench:media` makes a 24 MP photo, a 36 MP logo PNG, and a PDF in memory and times each
common transform cold (decode, transform, encode, store) and warm (read from the cache). No
credentials needed. With `-- --asset <id>` it uses that file's R2 original and the real
`derived/` cache: each cold run first deletes that one derivative (never the original).
Needs `DATABASE_URL` and the R2 settings.
