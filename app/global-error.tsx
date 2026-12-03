"use client";

import { useEffect } from "react";
import { TriangleAlert } from "lucide-react";
import "./globals.css";

/** Replaces the root layout when it fails, so it renders its own document and loads the global styles. */
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full">
        <title>Autumn Lake Healthcare · Something went wrong</title>
        <main className="flex min-h-screen items-center justify-center px-4 py-16">
          <div className="card flex w-full max-w-md flex-col items-center gap-3 px-6 py-10 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-ink-muted">
              <TriangleAlert className="h-5 w-5" aria-hidden />
            </span>
            <h1 className="text-xl font-semibold tracking-tight text-ink">Something went wrong.</h1>
            <p className="text-sm text-ink-muted">
              The Library could not load. Try again in a moment. If it keeps happening, tell an admin.
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => retry()}>
                Try again
              </button>
              {/* A full page load, since the app shell itself failed. */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a href="/" className="btn btn-secondary btn-sm">
                Back to Library
              </a>
            </div>
            {error.digest ? <p className="text-xs text-ink-faint">Reference: {error.digest}</p> : null}
          </div>
        </main>
      </body>
    </html>
  );
}
