# Navigation audit (15 October 2026)

Goal: moving between staff pages should feel instant. Live testing after PR #94 showed a full-page gray "Loading" skeleton for 0.5–0.7 s on every section except Core, a 1.1 s wait on the Logos collection, and a blank grid when a Library filter was ticked.

## How it was measured

Local production build (`next build` / `next start`) of `main` (f995af4) and of this branch, side by side, with headless Chromium (Playwright). The database is a local Postgres with the app schema: 180 files (20 pending), a "Logos" collection with 80 files, and 7 other collections. Sign-in was bypassed for the timing run only, and to look like production each sign-in check waited **350 ms** (Supabase `getUser()`) and each database query **25 ms**. That bypass is not in this branch. Production was not measured from here. Every number is a median of 3 runs (7 for curl), in milliseconds.

- **Cold click:** a fresh browser lands on Help and clicks the section about 0.3 s later, before the nav prefetches have finished. This is the live-site condition.
- **First visit:** land on Help, wait 2.5 s for prefetches, then click each section in turn.
- **Return visit:** click the same sections again within 2 minutes.
- "Skeleton" means the full-page Loading skeleton appeared. "Bar" means the new top progress bar appeared over the page that was already on screen.

## Why the live site showed skeletons

1. **Every section had a `loading.tsx`.** Whenever a click was not already answered by a prefetch, Next swapped the page for that skeleton until the server answered (sign-in check plus the page's queries).
2. **The prefetch queue was crowded.** Next runs about 4 prefetches at a time. On the Library each of the 48 cards sent its own prefetch requests as soon as it was on screen (a route-tree request and a loading-state request), so they queued alongside the nav links' full-page prefetches. Landing on the Library sent 45 page requests, 19 of them for cards. With production latency the nav prefetches were often still pending when someone clicked, so the click fell through to the skeleton. Core was usually done first because its page is the cheapest.
3. **Server waterfalls.** Pages waited for the sign-in check before starting any query. Collection pages then read the collection, then ran the expiry and release checks, then the files, plus share links they never show. Review read flags, then checks, then the queue, then its details.
4. **Filters:** new results replaced the grid as soon as the JSON arrived, so the visitor saw gray tiles until the new thumbnails downloaded.

I could not reproduce return-visit misses locally. Once prefetched, return visits were already cached on `main`. Return visits on the live site may have missed because a `router.refresh()`, a cache expiry, or an unfinished prefetch dropped the entry. With this branch, such a miss shows the current page and the top bar instead of a skeleton.

## Before / after: nav click to content

| Page | Cold click before | Cold click after | First visit before → after | Return visit before → after |
| --- | ---: | ---: | ---: | ---: |
| Library | 347, skeleton | **275**, bar, no skeleton | 84 → 72 | 125 → 55 |
| Core | 329, skeleton | **253**, bar | 23 → 20 | 14 → 11 |
| Collections | 428, skeleton | **407**, bar | 12 → 13 | 17 → 11 |
| Logos collection (from Collections) | 544, skeleton | **489**, bar | 549, skeleton → **313, no skeleton** | 52 → 63 |
| Review | 560, skeleton | **438**, bar | 32 → 34 | 18 → 15 |
| Requests | 432, skeleton | **411**, bar | 12 → 14 | 11 → 11 |
| Admin | 402, skeleton | **404**, bar | 9 → 11 | 10 → 11 |
| Account | 321, skeleton | **215**, bar | 11 → 11 | 31 → 10 |
| File page (from a Library card, after a 0.3 s hover) | | | 329 → 330 | 33 → 14 |
| Browser Back to the Library | | | | 194 → 147, no skeleton either way |

Skeletons on cold clicks: 3 of 3 runs on every section before, 0 of 3 after. The bar showed on 3 of 3 cold clicks and on none of the cached ones (it waits 120 ms before showing, so cached pages never flash it). On both builds the file page shows its picture view while the server answers: the card's name and thumbnail in place, with small placeholder bars. With no card in memory (opened from a Review row or a link), it now keeps the previous page instead of a gray skeleton.

On the first and return visits, single-digit to tens of ms means the page came from the browser cache.

## Server time (full page load, curl)

| Page | Before | After |
| --- | ---: | ---: |
| Library | 511 | 436 |
| Collections | 416 | 390 |
| Logos collection | 501 | 444 |
| Review | 473 | 393 |
| Requests | 416 | 392 |
| Admin | 415 | 390 |
| Account | 415 | 414 |
| Core | 415 | 414 |

The 350 ms sign-in check is the floor. Measured against Admin (the sign-in check plus the staff bar, almost nothing else), the page work dropped from about 95 to 45 ms on the Library, 85 to 55 ms on a collection, and 60 to 5 ms on Review. Requests already finished inside that window. The staff bar's badge counts now run during the sign-in check (about 25 ms off every full page load). On a client navigation only the page part runs, so the same savings apply there.

## Prefetch traffic, landing on the Library

| | Before | After |
| --- | ---: | ---: |
| Page requests in the first 5 s | 45 | 27 |
| Card prefetches | 19 | 0 |
| Nav pages fully prefetched | 9 of 9 | 9 of 9 |

## Library filter (thumbnails delayed 400 ms to stand in for Cloudinary)

| | Before | After |
| --- | --- | --- |
| Old results while loading | kept, dimmed | kept, dimmed, "Updating…" |
| New cards appear | about 555 ms, as gray tiles (1–3 of 1–4) | about 965 ms, with pictures (0 gray) |
| All pictures on screen | 970–1,100 ms | 960–975 ms |

## What changed

- **No full-page skeletons between staff pages.** Removed `loading.tsx` from the staff root, Core, Collections, a collection, Review, and every Settings section. Without a loading state, Next keeps the current page until the next one is ready.
- **Top progress bar (`NavProgress`).** A 3 px orange bar starts on any click that `<Link>` takes over, and on Back and Forward. It shows only after 120 ms and ends when the address changes. Plain links, downloads, and new tabs are left to the browser.
- **`KeepPreviousPage`.** The Library's own loading fallback (when no grid is in memory) and the file page's loading state (when there is no card thumbnail) suspend during a client navigation, so the current page stays. On a full page load they still show the skeleton.
- **Card links no longer prefetch just by being on screen.** Library cards, list rows, featured collections, More like this, and now Collections cards prefetch the whole page after a 120 ms hover or keyboard focus, so the nav links get the prefetch queue.
- **Return visits from the cache, refreshed quietly.** `staleTimes` stays at 2 minutes for visited pages and 5 minutes for fully prefetched ones. Library, Collections, a collection, Review, Requests, and Core stamp the server time on each render. When a cached page over a minute old is shown, it calls `router.refresh()` (the Library refetches `/api/library`) while the cached page stays on screen. Ages use the server's clock (`ServerClock`), so a wrong PC clock does not matter. Each page refreshes at most once a minute.
- **Filters keep the old grid** until the new results and their first 20 thumbnails are ready, at most 1.2 s after the results arrive.
- **Server work in parallel with sign-in (`early()` in `lib/early.ts`).** Reads that do not depend on the person start with `requireRole` and are used only after it passes: the Library grid, counts, facilities, featured collections, presets, and expiry role; both Collections lists; a collection's row, expiry and release checks, and presets; the Review queue; the Requests queue; and the badge counts. A saved search still waits for the person. The collection page no longer loads share links (they live on the edit page), and `getCollectionDetail` runs the row read and the checks together.

No database migrations. No new dependencies. No env changes.

## Security

- Every page still calls `requireRole` and returns nothing until it passes. Data started early is dropped if the check fails.
- Opening a file, downloading, and sharing still run their live checks. A cached page can show a file that was restricted in the last minute or two (5 at most for a prefetched page). Opening or downloading it is still refused.
- The read-time expiry and release checks (the same updates the nightly cron makes) now start alongside the sign-in check instead of after it. They only run for requests that already passed `proxy.ts`'s session check.
- `getUser()` is still called on every request, and the `app_users` row is still read every time. The session is not cached per person: that would let a signed-out or deactivated session keep working for the cache window.

## Left alone and trade-offs

- **Sign-in check cost.** At 350 ms it is most of every server answer. It stays, as above.
- **A quiet refresh clears every page in the browser cache** (that is how Next's refresh works). The nav links then prefetch their pages again, one server render each. This happens at most once a minute per page, and only when a cached page over a minute old is shown.
- **Full page loads of sections other than the Library and the file page** no longer stream a skeleton first. The browser waits for the finished page, with the same total time.
- **The file page itself** (about 330 ms of server work here) was not changed in this pass.
- **Cache Components / Partial Prefetching** remain off. They would change what may be cached, and every page here is per person.

---

# Site performance audit

Measured on 14 October 2026 with a local production build (`next build` / `next start`) and headless Chrome. The database is a local Postgres with the app schema and 180 approved files. Sign-in was bypassed for the timing run only (that bypass is not in this branch). Production Supabase `getUser()` and the remote database are slower than these numbers; ports 5432 and 6543 were blocked from this environment, so production SQL was not timed. Treat the times as a lower bound, and the before/after gap as the part we actually removed.

## What felt slow

1. **Back to the Library.** Opening a file was already quick. Going back could show the loading skeleton for about a second. Two things caused that. Every full page load waited on Cloudinary to create two named transforms that already exist; the SDK error text is `[object Object]`, so the "already exists" check never matched and both creates ran again on every request (about 600 ms here). Separately, dynamic pages were not kept in the browser, so a missed back/forward entry refetched the Library from the server and showed the skeleton. Scroll was restored after paint, so the grid could also jump.
2. **Moving between sections.** Library, Core, Collections, Review, Requests, and Admin are dynamic and have a loading skeleton. The default prefetch only fetches that skeleton, and the dynamic cache time is 0, so every click waited on the server.
3. **The Library paid for work it did not need on an empty search.** Facet counts planned five searches one after another, and a short or empty query still read AI settings before deciding to stay on keywords. Expiry and photo-release checks waited until after that planning.
4. **The staff header loaded the Supabase browser client on every page** (about 240 KB) so the notification bell could subscribe. The file page also loaded the upload pipeline before anyone uploaded a new version.
5. **Every Library thumbnail was preloaded at high priority**, including the ones below the fold, so they competed with the next navigation.
6. **Changing a Library filter called `history.pushState(null)`.** Next treats that as a route restore and refetches the page, on top of the `/api/library` request the grid already makes.

## Before / after

Same machine, same local database, same headless Chrome. "Document" is a full browser navigation until the heading is on screen. "Click" is a client navigation from the staff bar after the prefetched pages have arrived. Times are milliseconds.

| Page | Document before | Document after | Click after |
| --- | ---: | ---: | ---: |
| Library | 805 | 679 | 50 |
| Core | 234 | 95 | 17 |
| Collections | 365 | 65 | 7 |
| Review | 270 | 142 | 11 |
| Requests | 272 | 96 | 9 |
| Admin | 201 | 92 | 10 |
| Settings | 259 | 131 | (from Admin) |
| Account | 269 | 144 | |
| Upload | 237 | 161 | |
| Help | 288 | 150 | |

A second click on each section was 8–13 ms, with no new page request. The click-before column is not in the table: those clicks did send a server request, and the timing script's "page ready" check hit its 15 second cap even when the page had arrived, so it is not an honest user-facing number. The document column is the comparable server wait those clicks used to pay.

Warm document time to first byte for the Library, measured with curl: about 230–400 ms before (900 ms on the first hit, while Cloudinary was contacted), 36 ms after (498 ms on the first hit).

| Interaction | Before | After |
| --- | --- | --- |
| Open a file from the Library | 332 ms | 333 ms |
| Back to the Library, scrolled 900 px | 46 ms, scroll kept, no skeleton | 68 ms, scroll 900, no skeleton, 48 tiles the whole time |
| Images filter | address update plus a server restore of the page | address update plus `/api/library` only |
| Sidebar counts on first paint | a second request after 200 ms | arrived with the page; no `/api/library/facets` |

First-load JavaScript (uncompressed, from the production build):

| Page | Before | After |
| --- | ---: | ---: |
| Library | 933 KB | 702 KB |
| File page | 1,365 KB | 1,163 KB |
| Core | 893 KB | 656 KB |
| Collections | 826 KB | 588 KB |
| Review | 923 KB | 688 KB |
| Requests | 830 KB | 592 KB |
| Admin / Account | 826 KB | 588 KB |
| Settings | 908 KB | 672 KB |
| Upload | 847 KB | 609 KB |
| Help | 882 KB | 645 KB |

The drop is the Supabase browser client, which now loads when the notification bell subscribes instead of with the first paint. The file page also loads the new-version upload code only when that upload starts.

No database migrations.

## What changed

- Named Cloudinary transforms are recognized when they already exist, a real failure waits five minutes before retrying, and the document no longer waits on that check. Upload and import still wait for it.
- Dynamic pages stay in the signed-in browser for 2 minutes (`staleTimes.dynamic`). Fully prefetched pages stay for 5 minutes. The Library page asks for the same 2 minutes on its own.
- The staff bar, Upload, Account, Settings sections, and Admin tiles prefetch the whole page (`prefetch={true}`).
- Back to the Library paints the grid that was just on screen while a refetch streams, and restores scroll before paint.
- Library filter and Core layout changes pass the existing history entry through, so Next does not reload the page.
- Library search plans the grid and the sidebar together, skips AI reads for short queries, and runs the expiry and release checks in parallel with planning. Counts for the first paint are computed with the grid.
- The staff header, Settings, Admin, Requests, Review, and Core start independent reads together.
- Grid thumbnails below the first row load lazily. The file preview and the first row stay eager.
- No hydration warning and no dark-mode flash turned up. The theme script in `<head>` was already setting the theme before paint.

## Left alone

- Cache Components and partial prefetching. They change what is allowed to be cached, and this app's pages are per person.
- The upload rail's hashing and R2 client still sit in the root layout, so the file page's first load is still large. Pulling that out means the rail cannot hash a dropped file until the code arrives.
- Pictures stay on signed Cloudinary URLs rather than `next/image`. The grid already requests a 400 px derivative.
- A file that was just restricted can remain in a cached grid for up to 2 minutes (5 minutes if that page was prefetched). Opening it, downloading it, and sharing it still run the live checks.
- Production database time was not measured from this environment.
