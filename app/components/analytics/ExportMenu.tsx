"use client";

import { useState } from "react";
import { Download } from "lucide-react";

export function ExportMenu({ links }: { links: { href: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  if (links.length === 0) return null;
  if (links.length === 1) {
    return (
      <a className="btn btn-secondary btn-sm" href={links[0].href}>
        <Download aria-hidden />
        Export
      </a>
    );
  }
  return (
    <div className="relative">
      <button type="button" className="btn btn-secondary btn-sm" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        <Download aria-hidden />
        Export
      </button>
      {open ? (
        <div className="card absolute right-0 z-20 mt-1 w-56 p-1 shadow-pop" role="menu">
          {links.map((link) => (
            <a key={link.href} role="menuitem" href={link.href} className="block rounded-md px-2.5 py-1.5 text-sm hover:bg-subtle">
              {link.label}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
