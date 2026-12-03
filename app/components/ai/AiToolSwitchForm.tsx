import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import type { SwitchGroupView } from "@/lib/ai-tool-access";
import type { FormNotice } from "@/lib/form-notice";

/**
 * Checkboxes for AI tools, grouped by level, with the same names and descriptions the AI app
 * sees. Ticked means on. Each editable tool also posts a hidden `shown` entry, so the action
 * changes only tools this form showed (a tool not on the form keeps its switch).
 */
export function AiToolSwitchForm({
  groups,
  action,
  hidden,
  saveLabel = "Save tools",
  openLevels = [],
}: {
  groups: readonly SwitchGroupView[];
  action: (prev: FormNotice | null, formData: FormData) => Promise<FormNotice>;
  hidden: Record<string, string>;
  saveLabel?: string;
  /** Levels whose list starts open. */
  openLevels?: readonly string[];
}) {
  if (groups.length === 0) return <p className="text-sm text-ink-muted">No tools to switch.</p>;
  return (
    <NoticeForm action={action} className="space-y-3">
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {groups.map((group) => {
        const off = group.tools.filter((tool) => !tool.on).length;
        return (
          <details key={group.level} open={openLevels.includes(group.level) || off > 0} className="rounded-lg border border-border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink">
              {group.label} tools ({group.tools.length}
              {off > 0 ? `, ${off} off` : ""})
            </summary>
            <ul className="divide-y divide-border border-t border-border">
              {group.tools.map((tool) => (
                <li key={tool.name} className="px-3 py-2">
                  <label className={`flex items-start gap-3 text-sm ${tool.editable ? "" : "opacity-70"}`}>
                    {tool.editable ? <input type="hidden" name="shown" value={tool.name} /> : null}
                    <input
                      type="checkbox"
                      name="on"
                      value={tool.name}
                      defaultChecked={tool.on}
                      disabled={!tool.editable}
                      className="mt-0.5"
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 font-medium text-ink">
                        {tool.title}
                        <code className="text-xs font-normal text-ink-muted">{tool.name}</code>
                        {tool.note ? <span className="badge">{tool.note}</span> : null}
                      </span>
                      <span className="block text-ink-muted">{tool.summary}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
      <SubmitButton idle={saveLabel} pending="Saving…" className="btn btn-secondary btn-sm" />
    </NoticeForm>
  );
}
