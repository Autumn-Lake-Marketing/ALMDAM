import type { RequestStatus } from "@/lib/asset-request-rules";

/**
 * Where a request stands, as Atrium's step list (redesign mix). Drawn only from the stored status:
 * Asked → Being worked on → Delivered, or Asked → Declined. No new state.
 */
export function requestSteps(status: RequestStatus): { label: string; done: boolean }[] {
  if (status === "declined") {
    return [
      { label: "Asked", done: true },
      { label: "Declined", done: true },
    ];
  }
  return [
    { label: "Asked", done: true },
    { label: "Being worked on", done: status === "in_progress" || status === "fulfilled" },
    { label: "Delivered", done: status === "fulfilled" },
  ];
}

export function RequestSteps({ status }: { status: RequestStatus }) {
  const steps = requestSteps(status);
  return (
    <ol className="request-steps" aria-label="Progress">
      {steps.map((step) => (
        <li key={step.label} data-done={step.done ? "true" : undefined}>
          <i aria-hidden />
          <span>{step.label}</span>
          <span className="sr-only">{step.done ? " (done)" : " (not yet)"}</span>
        </li>
      ))}
    </ol>
  );
}
