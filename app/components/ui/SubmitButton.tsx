"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { showToast } from "@/app/components/ui/ToastHost";
import { type FormNotice } from "@/lib/form-notice";

export function SubmitButton({
  idle,
  pending,
  className = "btn btn-primary",
  disabled = false,
  ariaLabel,
}: {
  idle: string;
  pending: string;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const { pending: busy } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={disabled || busy} aria-busy={busy} aria-label={ariaLabel}>
      {busy ? <span className="btn-spinner" aria-hidden /> : null}
      {busy ? pending : idle}
    </button>
  );
}

export function FormResult({ state }: { state: FormNotice | null }) {
  const router = useRouter();
  const seen = useRef<number | null>(null);

  useEffect(() => {
    if (!state || seen.current === state.at) return;
    seen.current = state.at;
    showToast({ text: state.message, tone: state.ok ? "ok" : "danger" });
    if (state.ok) router.refresh();
  }, [state, router]);

  if (!state) return null;
  return (
    <p role="status" className={`text-sm font-medium ${state.ok ? "text-ink" : "text-danger"}`}>
      {state.message}
    </p>
  );
}

export function NoticeForm({
  action,
  className,
  children,
}: {
  action: (prev: FormNotice | null, formData: FormData) => Promise<FormNotice>;
  className?: string;
  children: ReactNode;
}) {
  const [state, formAction] = useActionState(action, null);
  return (
    <form action={formAction} className={className}>
      {children}
      <FormResult state={state} />
    </form>
  );
}
