"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Check, Copy, Link2 } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { StatusPill } from "@/app/components/ui/StatusPill";

export type LinkRow = {
  id: string;
  token: string;
  name: string;
  active: boolean;
  expires_at: string | null;
  creator_id: string | null;
  created_at: string;
  core?: boolean;
  require_creator?: boolean;
};

function expiryLabel(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

export function LinksList({ links }: { links: LinkRow[] }) {
  const router = useRouter();
  const [copied, setCopied] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);

  async function copyUrl(token: string) {
    const url = `${window.location.origin}/u/${token}`;
    await navigator.clipboard.writeText(url);
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 1500);
  }

  async function setActive(id: string, active: boolean) {
    setPending(id);
    setErrors((e) => {
      const next = { ...e };
      delete next[id];
      return next;
    });
    const res = await fetch(`/api/links/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setErrors((e) => ({ ...e, [id]: data.error ?? "Could not update." }));
      setPending(null);
      return;
    }
    setPending(null);
    router.refresh();
  }

  if (links.length === 0) {
    return (
      <EmptyState
        icon={Link2}
        title="No outside upload links yet"
        description="Send a link so people outside the company can upload files."
        action={{ href: "/admin/links/new", label: "New link" }}
      />
    );
  }

  return (
    <div className="card overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Status</th>
            <th>Expiry</th>
            <th>Created</th>
            <th>Creator</th>
            <th className="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {links.map((link) => (
            <tr key={link.id}>
              <td className="font-medium">
                <Link href={`/admin/links/${link.id}`} className="text-ink hover:underline">
                  {link.name}
                </Link>
                {link.core ? <span className="badge badge-core ml-2">Branding</span> : null}
                {link.require_creator ? <span className="badge ml-2">Requires who made this</span> : null}
              </td>
              <td>
                <StatusPill status={link.active ? "approved" : "neutral"} label={link.active ? "Active" : "Paused"} />
              </td>
              <td className="whitespace-nowrap text-ink-muted">{expiryLabel(link.expires_at)}</td>
              <td className="whitespace-nowrap text-ink-muted">{link.created_at.slice(0, 10)}</td>
              <td className="max-w-[14rem] truncate text-ink-muted">{link.creator_id ?? "—"}</td>
              <td>
                <div className="flex flex-wrap justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => copyUrl(link.token)}
                    className="btn btn-secondary btn-xs"
                  >
                    {copied === link.token ? <Check aria-hidden /> : <Copy aria-hidden />}
                    {copied === link.token ? "Copied" : "Copy URL"}
                  </button>
                  <button
                    type="button"
                    disabled={pending === link.id}
                    onClick={() => setActive(link.id, !link.active)}
                    className="btn btn-secondary btn-xs"
                  >
                    {link.active ? "Pause" : "Resume"}
                  </button>
                  <Link
                    href={`/admin/links/${link.id}#edit`}
                    className="btn btn-secondary btn-xs"
                  >
                    Edit
                  </Link>
                </div>
                {errors[link.id] ? (
                  <p role="alert" className="mt-1 text-right text-xs text-danger">
                    {errors[link.id]}
                  </p>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
