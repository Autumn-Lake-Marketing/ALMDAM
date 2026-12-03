/**
 * Staff and public request submits accept JSON (no file) or multipart (optional example).
 */

export async function readRequestPayload(
  request: Request,
): Promise<{ record: Record<string, unknown>; example: File | null } | { error: string }> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return { error: "Could not read that form." };
    }
    const record: Record<string, unknown> = {};
    let example: File | null = null;
    for (const [key, value] of form.entries()) {
      if (key === "example" && value instanceof File) {
        if (value.size > 0) example = value;
        continue;
      }
      if (typeof value !== "string") continue;
      if (key === "intended_uses") {
        const parts = value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        const current = record.intended_uses;
        record.intended_uses = [...(Array.isArray(current) ? (current as string[]) : []), ...parts];
        continue;
      }
      record[key] = value;
    }
    return { record, example };
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Invalid JSON" };
    return { record: body as Record<string, unknown>, example: null };
  } catch {
    return { error: "Invalid JSON" };
  }
}
