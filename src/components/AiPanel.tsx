import { defaultModelFor, GEMINI_MODEL_SUGGESTIONS, type AiProvider, type AiSettings } from "../lib/ai";
import { cn } from "../utils/cn";
import { inputCls, labelCls } from "./formStyles";

interface AiPanelProps {
  ai: AiSettings;
  busy: boolean;
  /** there is text to read */
  canRead: boolean;
  onUpdate: (patch: Partial<AiSettings>) => void;
  onRead: () => void;
}

export function AiPanel({ ai, busy, canRead, onUpdate, onRead }: AiPanelProps) {
  return (
    <div className="fade-up mt-4 rounded-xl border border-honey/25 bg-honey/[0.04] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-amber-100">🧭 AI Assist</p>
          <p className="mt-1 max-w-xl text-[11.5px] leading-relaxed text-amber-200/70">
            Let an AI model read itineraries in layouts the local parser has never seen. Your key is stored
            only in this browser and calls go straight to the provider. When on, AI runs automatically only
            when the local parser can’t build a complete result; you can also trigger it any time. Passenger
            names, contacts, booking references and ticket numbers it recognises are removed before sending;
            a name with no label or title may still get through.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRead}
            disabled={busy || !canRead}
            className="rounded-lg bg-honey px-3.5 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? "Reading…" : "Read with AI"}
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div>
          <label className={labelCls}>Provider</label>
          <select
            className={inputCls}
            value={ai.provider}
            onChange={(e) => {
              const provider = e.target.value as AiProvider;
              onUpdate({ provider, model: defaultModelFor(provider) });
            }}
          >
            <option value="gemini">Google Gemini</option>
            <option value="openai">OpenAI</option>
            <option value="custom">Custom (OpenAI-compatible)</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Model</label>
          <input
            className={inputCls}
            value={ai.model}
            placeholder={defaultModelFor(ai.provider)}
            list={ai.provider === "gemini" ? "ai-model-suggestions" : undefined}
            onChange={(e) => onUpdate({ model: e.target.value })}
          />
          {ai.provider === "gemini" && (
            <datalist id="ai-model-suggestions">
              {GEMINI_MODEL_SUGGESTIONS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          )}
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls}>API key</label>
          <input
            type="password"
            className={inputCls}
            value={ai.apiKey}
            placeholder="paste your API key"
            autoComplete="off"
            onChange={(e) => onUpdate({ apiKey: e.target.value })}
          />
          {ai.provider === "gemini" && (
            <div className="mt-1.5 text-[10.5px] leading-relaxed text-amber-200/55">
              New to Gemini? 1. Go to{" "}
              <a
                href="https://aistudio.google.com/api-keys"
                target="_blank"
                rel="noreferrer"
                className="text-amber-200 underline underline-offset-2 hover:text-amber-100"
              >Google AI Studio API keys</a>. 2. Click the copy icon next to your key. 3. Click this API key box and paste. Your key stays in this browser.
            </div>
          )}
        </div>
        <div className="sm:col-span-2">
          <label className={labelCls}>Fallback models (optional)</label>
          <input
            className={inputCls}
            value={ai.fallbackModels ?? ""}
            placeholder="comma separated — tried if the main model is unavailable or overloaded"
            onChange={(e) => onUpdate({ fallbackModels: e.target.value })}
          />
          <p className="mt-1 text-[10.5px] text-amber-200/50">
            Unavailable models (HTTP 404) are skipped. Busy models (HTTP 503) are retried with backoff,
            then these fallbacks are tried in order. Invalid requests (HTTP 400) show the provider response.
          </p>
        </div>
        {ai.provider === "custom" && (
          <div className="sm:col-span-2">
            <label className={labelCls}>Base URL</label>
            <input
              className={inputCls}
              value={ai.baseUrl}
              placeholder="https://your-endpoint/v1"
              onChange={(e) => onUpdate({ baseUrl: e.target.value })}
            />
          </div>
        )}
      </div>

      <div className="mt-3 flex items-center justify-between">
        <span className="text-[11.5px] text-amber-200/80">
          Enable AI Assist
          <span className="ml-1.5 text-[10.5px] text-amber-200/50">(auto-runs when the local parser fails)</span>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={ai.enabled}
          onClick={() => onUpdate({ enabled: !ai.enabled })}
          className={cn(
            "relative h-6 w-11 shrink-0 rounded-full transition-colors",
            ai.enabled ? "bg-honey" : "bg-slate-700"
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all",
              ai.enabled ? "left-[22px]" : "left-0.5"
            )}
          />
        </button>
      </div>

      {ai.enabled && (
        <div className="mt-3 flex items-center justify-between border-t border-honey/15 pt-3">
          <span className="text-[11.5px] text-amber-200/80">
            {ai.provider === "gemini"
              ? "🌐 Use Google Search for airline codes, aircraft & booking classes"
              : "🌐 Use online lookup for missing aircraft & booking classes"}
            <span className="ml-1.5 text-[10.5px] text-amber-200/50">
              ({ai.provider === "gemini"
                ? "for unfamiliar layouts and missing/unknown details; results are best-effort and may need verification"
                : "Google Search grounding is Gemini-only; other providers use model knowledge"})
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={ai.searchOnline}
            onClick={() => onUpdate({ searchOnline: !ai.searchOnline })}
            className={cn(
              "relative h-6 w-11 shrink-0 rounded-full transition-colors",
              ai.searchOnline ? "bg-honey" : "bg-slate-700"
            )}
          >
            <span
              className={cn(
                "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all",
                ai.searchOnline ? "left-[22px]" : "left-0.5"
              )}
            />
          </button>
        </div>
      )}
    </div>
  );
}
