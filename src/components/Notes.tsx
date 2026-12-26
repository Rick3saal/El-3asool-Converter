import type { Issue } from "../lib/types";
import { cn } from "../utils/cn";

/* ---- shared notes list (parse notes, warnings, errors) ---- */

export function NotesList({ issues, info }: { issues: Issue[]; info: Issue | null }) {
  if (issues.length === 0 && !info) return null;
  return (
    <div className="fade-up space-y-2">
      {issues.map((issue, idx) => (
        <IssueRow key={idx} issue={issue} />
      ))}
      {info && <IssueRow issue={info} />}
    </div>
  );
}

export function IssueRow({ issue }: { issue: Issue }) {
  const styles =
    issue.level === "error"
      ? "border-rose-400/25 bg-rose-400/[0.06] text-rose-200"
      : issue.level === "warn"
        ? "border-amber-300/25 bg-amber-300/[0.06] text-amber-200"
        : "border-sky-300/20 bg-sky-300/[0.05] text-sky-200";
  const icon = issue.level === "error" ? "⚠" : issue.level === "warn" ? "!" : "✦";
  return (
    <div
      className={cn(
        "fade-up flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12.5px] leading-relaxed",
        styles
      )}
    >
      <span className="mt-px shrink-0 text-[11px] opacity-70">{icon}</span>
      <span className="min-w-0">{issue.text}</span>
    </div>
  );
}
