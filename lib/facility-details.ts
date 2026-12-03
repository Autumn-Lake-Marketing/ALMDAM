import "server-only";
import { db } from "./db";
import { isUuid } from "./assets";
import { buildAuditSummary, logAudit } from "./audit";
import { isMissingRelation } from "./pg-errors";
import type { FacilityDetails, FacilityDetailsInput } from "./facility-details-rules";

/**
 * asset_library.facility_details (migration 20261018120000_facility_details.sql). Admins edit rows
 * on /admin/facilities; the brand template generator reads them. Before the migration every read
 * throws FacilityDetailsMissingError so pages can say "apply the migration".
 */

export class FacilityDetailsMissingError extends Error {
  constructor() {
    super("Facility details are not set up yet. Apply the facility details migration.");
    this.name = "FacilityDetailsMissingError";
  }
}

const SELECT = `select d.id::text as id,
                       d.facility_id::text as facility_id,
                       f.name as facility_name,
                       d.core_kit_id::text as core_kit_id,
                       k.name as core_kit_name,
                       d.display_name, d.street, d.city, d.state, d.zip, d.website,
                       d.main_phone, d.fax, d.notes, d.needs_review,
                       d.updated_at::text as updated_at, d.updated_by_email
                  from asset_library.facility_details d
                  left join asset_library.facilities f on f.id = d.facility_id
                  left join asset_library.core_kits k on k.id = d.core_kit_id`;

async function query<T>(text: string, values: unknown[] = []): Promise<T[]> {
  try {
    const { rows } = await db().query(text, values);
    return rows as T[];
  } catch (error) {
    if (isMissingRelation(error)) throw new FacilityDetailsMissingError();
    throw error;
  }
}

/** Every facility, by name. */
export async function listFacilityDetails(): Promise<FacilityDetails[]> {
  return query<FacilityDetails>(`${SELECT} order by lower(d.display_name)`);
}

export async function getFacilityDetails(id: string): Promise<FacilityDetails | null> {
  if (!isUuid(id)) return null;
  const rows = await query<FacilityDetails>(`${SELECT} where d.id = $1::uuid`, [id]);
  return rows[0] ?? null;
}

export class FacilityDetailsConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FacilityDetailsConflictError";
  }
}

const CHANGE_KEYS = [
  "display_name",
  "facility_id",
  "core_kit_id",
  "street",
  "city",
  "state",
  "zip",
  "website",
  "main_phone",
  "fax",
  "notes",
  "needs_review",
] as const;

/** Saves an admin edit and logs which fields changed (values for printed fields only; never notes). */
export async function updateFacilityDetails(
  id: string,
  input: FacilityDetailsInput,
  actor: { id: string; email: string },
): Promise<FacilityDetails | null> {
  const before = await getFacilityDetails(id);
  if (!before) return null;
  try {
    await db().query(
      `update asset_library.facility_details
          set display_name = $2, facility_id = $3::uuid, core_kit_id = $4::uuid,
              street = $5, city = $6, state = $7, zip = $8, website = $9,
              main_phone = $10, fax = $11, notes = $12, needs_review = $13,
              updated_by_email = $14
        where id = $1::uuid`,
      [
        id,
        input.display_name,
        input.facility_id,
        input.core_kit_id,
        input.street,
        input.city,
        input.state,
        input.zip,
        input.website,
        input.main_phone,
        input.fax,
        input.notes,
        input.needs_review,
        actor.email,
      ],
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "23505") {
      throw new FacilityDetailsConflictError("Another facility already uses that name or facility link.");
    }
    if (code === "23503") throw new FacilityDetailsConflictError("That facility or Branding kit no longer exists.");
    if (code === "23514") throw new FacilityDetailsConflictError("One of the fields is not in the expected format.");
    throw error;
  }
  const after = await getFacilityDetails(id);
  const changed = CHANGE_KEYS.filter((key) => (before[key] ?? null) !== (input[key] ?? null));
  if (changed.length > 0) {
    const printed = (row: Record<string, unknown>) =>
      Object.fromEntries(changed.filter((key) => key !== "notes").map((key) => [key, row[key] ?? null]));
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "facility.details_edit",
      entityType: "facility",
      entityId: id,
      before: printed(before),
      after: printed(input),
      summary: buildAuditSummary({ action: "facility.details_edit", actorEmail: actor.email, detail: input.display_name.slice(0, 80) }),
    });
  }
  return after;
}

/** Branding kits filed under Facility, for the admin link picker. */
export async function listFacilityKitOptions(): Promise<{ id: string; name: string }[]> {
  const { rows } = await db().query<{ id: string; name: string }>(
    `select id::text as id, name from asset_library.core_kits
      where btrim(name) ~* '^facility[[:space:]]*·'
      order by lower(name)`,
  );
  return rows;
}
