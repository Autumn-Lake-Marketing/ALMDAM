"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { guessVariantLabel, isSvgMime, VARIANT_ROLE_PRESETS } from "@/lib/core-download";

export type CoreMembershipView = {
  kit_id: string;
  kit_name: string;
  label: string;
};

export type CoreKitOption = { id: string; name: string };

export function CorePromote({
  assetId,
  filename,
  mimeType,
  membership,
  kits,
  compact = false,
}: {
  assetId: string;
  filename: string;
  mimeType?: string;
  membership: CoreMembershipView | null;
  kits: CoreKitOption[];
  compact?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachId, setAttachId] = useState(kits[0]?.id ?? "");
  const [label, setLabel] = useState(guessVariantLabel(filename));
  const [kitName, setKitName] = useState(filename.replace(/\.[^.]+$/, "") || "Branding asset");

  if (membership) {
    return (
      <p className="text-sm text-ink-muted">
        Branding variant ({membership.label}) in{" "}
        <Link href={`/branding/${membership.kit_id}`} className="link">
          {membership.kit_name}
        </Link>
      </p>
    );
  }

  async function promote() {
    const name = kitName.trim();
    const role = label.trim();
    if (!name || !role) {
      setError("Name and variant label are required.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await fetch("/api/core", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        variants: [{ asset_id: assetId, label: role }],
        tintable: isSvgMime(mimeType ?? "", filename),
        master_svg_asset_id: isSvgMime(mimeType ?? "", filename) ? assetId : null,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; id?: string };
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Could not promote.");
      return;
    }
    router.push(data.id ? `/branding/${data.id}` : "/branding");
    router.refresh();
  }

  async function attach() {
    if (!attachId) {
      setError("Pick a kit.");
      return;
    }
    const role = label.trim();
    if (!role) {
      setError("Variant label is required.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/core/${attachId}/variants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ asset_id: assetId, label: role }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Could not attach.");
      return;
    }
    router.push(`/branding/${attachId}`);
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <datalist id={`core-roles-${assetId}`}>
        {VARIANT_ROLE_PRESETS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      {!compact ? (
        <label className="block text-sm">
          <span className="field-label">Kit name</span>
          <input
            type="text"
            value={kitName}
            onChange={(e) => setKitName(e.target.value)}
            className="field mt-1 w-full"
          />
        </label>
      ) : null}
      <label className="block text-sm">
        <span className="field-label">Variant label</span>
        <input
          type="text"
          list={`core-roles-${assetId}`}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className="field mt-1 w-full"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void promote()}
          className="btn btn-secondary"
        >
          Add to Branding
        </button>
      </div>
      {kits.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-sm">
            <span className="field-label">Or attach to kit</span>
            <select
              value={attachId}
              onChange={(e) => setAttachId(e.target.value)}
              className="field mt-1 w-full"
            >
              {kits.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || !attachId}
            onClick={() => void attach()}
            className="btn btn-secondary"
          >
            Attach
          </button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
