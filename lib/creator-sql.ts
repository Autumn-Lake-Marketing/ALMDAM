/**
 * SQL pieces for Creators (alias `cr` for asset_library.asset_creators). Pure strings, shared by
 * search, the Creator filter, and the file page (Review page fixes, item 11).
 *
 * `to_jsonb(u)->>'display_name'` reads the column whether or not 20261026120000_review_page_fixes.sql
 * is applied yet (before it, every person reads as having no display name).
 */

/** The linked person's display name: by user id, else by the Creator's email. */
export const CREATOR_USER_DISPLAY_SQL = `(select nullif(btrim(to_jsonb(u)->>'display_name'), '')
     from asset_library.app_users u
    where u.id = cr.user_id or (cr.user_id is null and cr.email is not null and u.email = cr.email)
    order by (u.id = cr.user_id) desc
    limit 1)`;

/** The text a Creator shows, as `creatorDisplayName` in lib/creator-rules.ts. */
export const CREATOR_DISPLAY_SQL = `coalesce(${CREATOR_USER_DISPLAY_SQL},
    case when strpos(cr.name, '@') > 0 then split_part(cr.name, '@', 1) else cr.name end)`;

/**
 * The Creator filter's key: one per person. A Creator linked to an account is keyed by that
 * account's current email, so every file the account made groups under one entry whatever was
 * stored on the row; a Creator with only an email by the email; a typed name by its lower-case
 * spelling with runs of spaces read as one. Typed names an admin links to an account
 * (Admin → Creator names) become the account's key.
 */
export const CREATOR_KEY_SQL = `coalesce(
    (select u.email from asset_library.app_users u where u.id = cr.user_id),
    cr.email,
    lower(regexp_replace(btrim(cr.name), '\\s+', ' ', 'g')))`;
