import { formatFromFile, type EmbeddedMetadata } from "@/lib/embedded-metadata";

export function FromFileReadout({
  meta,
  description = false,
}: {
  meta: EmbeddedMetadata | null;
  description?: boolean;
}) {
  const line = formatFromFile(meta);
  if (!line && !(description && meta?.description)) return null;
  return (
    <div className="space-y-0.5 text-xs text-ink-muted">
      {line ? <p>From file: {line}</p> : null}
      {description && meta?.description ? <p>{meta.description}</p> : null}
    </div>
  );
}
