import "server-only";

import { cache } from "react";
import {
  AI_SETTING_KEYS,
  DEFAULT_AI_SETTINGS,
  aiSettingsFromRows,
  type AiSettingKey,
  type AiSettings,
} from "./ai-settings";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

export const getAiSettings = cache(async (): Promise<AiSettings> => {
  try {
    const { rows } = await db().query<{ key: string; value: unknown }>(
      `select key, value from asset_library.app_settings where key = any($1::text[])`,
      [[...AI_SETTING_KEYS]],
    );
    return aiSettingsFromRows(rows);
  } catch (error) {
    if (isMissingRelation(error)) return { ...DEFAULT_AI_SETTINGS };
    throw error;
  }
});

export async function saveAiSettingValues(
  values: Partial<Record<AiSettingKey, unknown>>,
  updatedByEmail: string,
): Promise<void> {
  const keys = Object.keys(values).filter((key): key is AiSettingKey =>
    (AI_SETTING_KEYS as readonly string[]).includes(key),
  );
  if (keys.length === 0) return;
  const client = await db().connect();
  try {
    await client.query("begin");
    for (const key of keys) {
      const value = values[key];
      const json = typeof value === "boolean" ? value : JSON.stringify(value);
      const sql =
        typeof value === "boolean"
          ? `insert into asset_library.app_settings (key, value, updated_at, updated_by_email)
             values ($1, to_jsonb($2::boolean), now(), $3)
             on conflict (key) do update
               set value = excluded.value, updated_at = now(), updated_by_email = excluded.updated_by_email`
          : `insert into asset_library.app_settings (key, value, updated_at, updated_by_email)
             values ($1, to_jsonb($2::text), now(), $3)
             on conflict (key) do update
               set value = excluded.value, updated_at = now(), updated_by_email = excluded.updated_by_email`;
      await client.query(sql, [key, json, updatedByEmail]);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
