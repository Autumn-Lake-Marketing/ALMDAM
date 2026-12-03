import Link from "next/link";
import { ShieldAlert } from "lucide-react";

export default function Forbidden() {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-16">
      <div className="card flex w-full max-w-md flex-col items-center gap-3 px-6 py-10 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-ink-muted">
          <ShieldAlert className="h-5 w-5" aria-hidden />
        </span>
        <h1 className="text-xl font-semibold tracking-tight text-ink">You do not have access to that.</h1>
        <p className="text-sm text-ink-muted">Ask an admin if you need access.</p>
        <Link href="/" className="btn btn-primary btn-sm mt-2">
          Back to Library
        </Link>
      </div>
    </main>
  );
}
