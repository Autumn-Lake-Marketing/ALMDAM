"use client";

import { useFormStatus } from "react-dom";

export function SubmitButton({ children, className = "" }: { children: string; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-disabled={pending}
      className={`btn btn-primary ${className}`}
    >
      {pending ? "Please wait…" : children}
    </button>
  );
}
