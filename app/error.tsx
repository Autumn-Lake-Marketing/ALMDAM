"use client";

import Link from "next/link";
import { useEffect } from "react";
import { TriangleAlert } from "lucide-react";

export default function Error({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    // Browser console only. Production server errors arrive here as a generic message plus the digest.
    console.error(error);
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <div className="card flex w-full max-w-md flex-col items-center gap-3 px-6 py-10 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-ink-muted">
          <TriangleAlert className="h-5 w-5" aria-hidden />
        </span>
        <h1 className="text-xl font-semibold tracking-tight text-ink">Something went wrong.</h1>
        <p className="text-sm text-ink-muted">
          This page could not load. Try again, or go back to the Library. If it keeps happening, tell an admin.
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => retry()}>
            Try again
          </button>
          <Link href="/" className="btn btn-secondary btn-sm">
            Back to Library
          </Link>
        </div>
        {error.digest ? <p className="text-xs text-ink-faint">Reference: {error.digest}</p> : null}
      </div>
    </main>
  );
}
