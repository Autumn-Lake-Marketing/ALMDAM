"use server";

import { requireRole } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import { isUuid } from "@/lib/assets";
import { isFormNotice, notice, type FormNotice } from "@/lib/form-notice";
import { friendlyDbMessage } from "@/lib/pg-errors";
import { parsePresetInput } from "@/lib/download-presets";
import {
  createPresetWithAudit,
  movePresetWithAudit,
  PRESET_NOT_FOUND,
  setPresetActiveWithAudit,
  updatePresetWithAudit,
} from "@/lib/download-preset-admin";

async function admin() {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Sign in required.");
  if (!(await getFeatureFlag("download_presets_admin_enabled"))) {
    return notice(false, "Download size editing is turned off.");
  }
  return user;
}

function readPreset(formData: FormData) {
  return parsePresetInput({
    name: formData.get("name"),
    slug: formData.get("slug"),
    format: formData.get("format"),
    max_width: formData.get("max_width"),
    max_height: formData.get("max_height"),
    quality: formData.get("quality"),
    crop_aspect: formData.get("crop_aspect"),
    active: formData.get("active"),
  });
}

export async function createDownloadPreset(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  const parsed = readPreset(formData);
  if (!parsed.ok) return notice(false, parsed.error);
  try {
    const result = await createPresetWithAudit(parsed.value, actor);
    if (!result.ok) return notice(false, result.error);
  } catch (err) {
    return notice(false, friendlyDbMessage(err));
  }
  return notice(true, "Size added");
}

export async function updateDownloadPresetAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  const id = String(formData.get("id") ?? "").trim();
  if (!isUuid(id)) return notice(false, PRESET_NOT_FOUND);
  const parsed = readPreset(formData);
  if (!parsed.ok) return notice(false, parsed.error);
  try {
    const result = await updatePresetWithAudit(id, parsed.value, actor);
    if (!result.ok) return notice(false, result.error);
  } catch (err) {
    return notice(false, friendlyDbMessage(err));
  }
  return notice(true, "Saved");
}

export async function setDownloadPresetActiveAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  const id = String(formData.get("id") ?? "").trim();
  if (!isUuid(id)) return notice(false, PRESET_NOT_FOUND);
  const active = String(formData.get("active") ?? "") === "true";
  try {
    const result = await setPresetActiveWithAudit(id, active, actor);
    if (!result.ok) return notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
  return notice(true, active ? "Size turned on" : "Size turned off");
}

export async function moveDownloadPresetAction(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const actor = await admin();
  if (isFormNotice(actor)) return actor;
  const id = String(formData.get("id") ?? "").trim();
  const direction = String(formData.get("direction") ?? "");
  if (!isUuid(id)) return notice(false, PRESET_NOT_FOUND);
  if (direction !== "up" && direction !== "down") return notice(false, "Could not reorder that size.");
  try {
    const result = await movePresetWithAudit(id, direction, actor);
    if (!result.ok) return notice(false, result.error);
  } catch (error) {
    return notice(false, friendlyDbMessage(error));
  }
  return notice(true, "Order saved");
}
