import Link from "next/link";
import type { Metadata } from "next";
import { SearchX } from "lucide-react";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <div className="card flex w-full max-w-md flex-col items-center gap-3 px-6 py-10 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-ink-muted">
          <SearchX className="h-5 w-5" aria-hidden />
        </span>
        <h1 className="text-xl font-semibold tracking-tight text-ink">We could not find that page.</h1>
        <p className="text-sm text-ink-muted">The link may be old, or the file may have been removed.</p>
        <Link href="/" className="btn btn-primary btn-sm mt-2">
          Back to Library
        </Link>
      </div>
    </main>
  );
}
