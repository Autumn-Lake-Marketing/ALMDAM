import { Bot } from "lucide-react";

/** Marks an Activity row an AI app did for the person named next to it. */
export function AiBadge({ title }: { title?: string }) {
  return (
    <span className="badge ml-2 inline-flex items-center gap-1 align-middle" title={title ?? "Done by an AI app for this person"}>
      <Bot className="h-3 w-3" aria-hidden />
      AI
    </span>
  );
}
