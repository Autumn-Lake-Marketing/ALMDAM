"use server";

import { redirect } from "next/navigation";
import { requireCapability } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { archiveCollection, removeCollection } from "@/lib/collection-admin";
import { COLLECTION_ADMIN_NOT_READY, getCollection } from "@/lib/collections";
import { isFormNotice, notice, type FormNotice } from "@/lib/form-notice";
import { collectionChangeRefusal } from "@/lib/mcp-admin-rules";
import { friendlyDbMessage, isMissingRelation, pgErrorCode } from "@/lib/pg-errors";

/**
 * Archive, unarchive, and delete on Collections → Edit (admins). The AI connector's Admin tools
 * call the same functions (lib/collection-admin.ts).
 */
async function admin() {
  const user = await requireCapability("collections", { role: "admin" });
  if (user instanceof Response) return notice(false, "Sign in required.");
  return user;
}

function failure(error: unknown): FormNotice {
  if (pgErrorCode(error) === "42501" || isMissingRelation(error)) return notice(false, COLLECTION_ADMIN_NOT_READY);
  return notice(false, friendlyDbMessage(error));
}

export async function setCollectionArchivedAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  const id = String(formData.get("id") ?? "");
  const archived = String(formData.get("archived") ?? "") === "true";
  if (!isUuid(id)) return notice(false, "That collection was not found.");
  try {
    const collection = await getCollection(id);
    if (!collection) return notice(false, "That collection was not found.");
    const refusal = collectionChangeRefusal(collection, { allowArchived: true });
    if (refusal) return notice(false, refusal);
    const done = await archiveCollection({ id, archived, actor: { id: user.id, email: user.email } });
    if (!done) return notice(false, "That collection was not found.");
    const off = done.revoked.gallery + done.revoked.share;
    return notice(
      true,
      archived ? (off > 0 ? `Archived. ${off} ${off === 1 ? "link was" : "links were"} turned off.` : "Archived") : "Unarchived",
    );
  } catch (error) {
    return failure(error);
  }
}

export async function deleteCollectionAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await admin();
  if (isFormNotice(user)) return user;
  const id = String(formData.get("id") ?? "");
  const typed = String(formData.get("confirm_name") ?? "").trim();
  if (!isUuid(id)) return notice(false, "That collection was not found.");
  try {
    const collection = await getCollection(id);
    if (!collection) return notice(false, "That collection was not found.");
    const refusal = collectionChangeRefusal(collection, { allowArchived: true });
    if (refusal) return notice(false, refusal);
    if (typed !== collection.name.trim()) return notice(false, "Type the collection's name exactly to delete it.");
    const deleted = await removeCollection({ id, actor: { id: user.id, email: user.email } });
    if (!deleted) return notice(false, "That collection was not found.");
  } catch (error) {
    return failure(error);
  }
  redirect("/collections");
}
