import { cn } from "../utils/cn";

function CopyButton({
  label,
  copied,
  disabled,
  onCopy,
  className,
}: {
  label: string;
  copied: boolean;
  disabled?: boolean;
  onCopy: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onCopy}
      disabled={disabled}
      className={cn(
        "rounded-lg border px-3.5 py-1.5 text-xs font-bold tracking-wide transition-all duration-200",
        copied
          ? "border-emerald-400/45 bg-emerald-400/15 text-emerald-300 shadow-[0_0_20px_rgba(52,211,153,0.18)]"
          : "border-honey/35 bg-honey/[0.08] text-honey hover:border-honey/60 hover:bg-honey/20 hover:shadow-[0_0_22px_rgba(245,197,24,0.22)] active:scale-95",
        disabled && "cursor-not-allowed opacity-35 hover:border-honey/35 hover:bg-honey/[0.08] hover:shadow-none",
        className
      )}
    >
      {copied ? "Copied ✓" : label}
    </button>
  );
}

export function OutputCard({
  title,
  text,
  emptyText,
  copied,
  locked,
  asking,
  onCopy,
  className,
  wrap,
  onFocus,
  hint,
  titleAttr,
}: {
  title: string;
  text: string;
  emptyText?: string;
  copied: boolean;
  /** AI is still reading, so this text may change */
  locked?: boolean;
  /** the trip has an error and the next press copies it anyway */
  asking?: boolean;
  onCopy: () => void;
  className?: string;
  wrap: boolean;
  onFocus?: () => void;
  hint?: string;
  titleAttr?: string;
}) {
  const has = text.length > 0;
  const lineCount = has ? text.split("\n").filter((l) => l.trim()).length : 0;
  return (
    <section
      className={cn(
        "glass glass-hover fade-up group relative flex min-w-0 flex-col overflow-hidden rounded-2xl",
        className
      )}
    >
      <div className="card-accent absolute inset-x-0 top-0 h-px opacity-70 transition-opacity duration-300 group-hover:opacity-100" />
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-white/[0.07] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full transition-colors",
              has ? "bg-honey shadow-[0_0_10px_rgba(245,197,24,0.8)]" : "bg-slate-600"
            )}
          />
          <h3 className="truncate text-[11px] font-bold tracking-[0.2em] text-slate-200" title={titleAttr ?? hint}>
            {title}
          </h3>
          {has && (
            <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[9.5px] font-semibold tabular-nums text-slate-400">
              {lineCount}
            </span>
          )}
          {hint && (
            <span className="hidden truncate text-[10px] font-medium text-slate-500 xl:inline" title={hint}>
              {hint}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onFocus && (
            <button
              type="button"
              onClick={onFocus}
              title="Show this part on its own, full size"
              className="rounded-md border border-white/10 px-2 py-1 text-[10.5px] font-bold leading-none text-slate-400 transition hover:border-honey/40 hover:bg-honey/10 hover:text-honey"
            >
              ⤢
            </button>
          )}
          <CopyButton label={asking ? "Copy anyway?" : "Copy"} copied={copied} disabled={!has || locked} onCopy={onCopy} />
        </div>
      </header>
      {has ? (
        <pre
          className={cn(
            "sabre-scroll out-pre min-w-0 px-3.5 py-3 font-mono text-slate-100 selection:bg-honey/30",
            wrap ? "out-pre-wrap" : "out-pre-nowrap",
            "overflow-x-auto lg:min-h-0 lg:flex-1 lg:overflow-y-auto"
          )}
        >
          {text}
        </pre>
      ) : (
        <p className="px-3.5 py-3 text-[12px] italic text-slate-500">{emptyText ?? "—"}</p>
      )}
    </section>
  );
}
