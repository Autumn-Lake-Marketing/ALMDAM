"use server";

import { requireRole } from "@/lib/auth";
import { notice, type FormNotice } from "@/lib/form-notice";
import { friendlyDbMessage } from "@/lib/pg-errors";
import { createRegion, removeRegion, renameRegion, type RegionResult } from "@/lib/regions";

/**
 * Settings → Library → Regions. Admins only: every action checks requireRole("admin") on the
 * server before it touches the list (hiding the panel is not the check).
 */

async function asAdmin(work: (actor: { id: string; email: string }) => Promise<RegionResult>): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, user.status === 401 ? "Sign in required." : "Only admins can change regions.");
  try {
    const result = await work({ id: user.id, email: user.email });
    return result.ok ? notice(true, result.message) : notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
}

export async function addRegionAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  return asAdmin((actor) => createRegion({ name: formData.get("name"), actor }));
}

export async function renameRegionAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  return asAdmin((actor) => renameRegion({ id: formData.get("id"), name: formData.get("name"), actor }));
}

export async function removeRegionAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  return asAdmin((actor) => removeRegion({ id: formData.get("id"), actor }));
}
