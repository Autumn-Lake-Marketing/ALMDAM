/** Plain-English lines for Settings actions. */

export function plainModelName(modelId: string): string {
  const id = modelId.toLowerCase();
  if (id.includes("haiku")) return "Claude Haiku";
  if (id.includes("sonnet")) return "Claude Sonnet";
  if (id.includes("embedding")) return "the search model";
  const name = modelId.split("/").pop()?.replace(/[-_]+/g, " ").trim();
  return name || "the model";
}

export function plainGatewayReason(code: string): string {
  switch (code) {
    case "auth":
      return "the AI connection is not set up";
    case "billing_required":
      return "the AI account needs billing turned on";
    case "insufficient_credits":
      return "the AI account is out of credits";
    case "budget_exceeded":
      return "the AI budget is used up";
    case "zdr_unavailable":
      return "this model cannot promise it will delete images after use";
    case "model_not_found":
      return "that model was not found";
    case "rate_limited":
      return "too many requests just now. Wait a minute and try again";
    case "unavailable":
      return "the AI service did not answer";
    case "embedding_dimension_mismatch":
      return "the model returned an unexpected result";
    default:
      return "something went wrong";
  }
}

export function connectionMessage(input: {
  ok: boolean;
  modelId: string;
  elapsedMs: number;
  code?: string | null;
}): string {
  if (!input.ok) return `Couldn't connect: ${plainGatewayReason(input.code ?? "other")}`;
  const seconds = (Math.max(0, input.elapsedMs) / 1000).toFixed(1);
  return `Connection works (${plainModelName(input.modelId)} answered in ${seconds} s)`;
}

export function batchMessage(input: {
  analyzed: number;
  remaining: number | null;
  failed: number;
}): string {
  const left = input.remaining ?? 0;
  const base = `Tagged ${input.analyzed} files, ${left} left`;
  if (input.failed > 0) return `${base}. ${input.failed} could not be tagged.`;
  return base;
}
