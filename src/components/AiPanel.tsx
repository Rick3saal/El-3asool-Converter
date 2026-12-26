import { useState } from "react";
import { checkAiKey, defaultModelFor, GEMINI_MODEL_SUGGESTIONS, type AiProvider, type AiSettings } from "../lib/ai";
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

const linkCls = "font-semibold text-amber-200 underline underline-offset-2 hover:text-amber-100";

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onChange}
      className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors", on ? "bg-honey" : "bg-slate-700")}
    >
      <span
        className={cn(
          "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all",
          on ? "left-[22px]" : "left-0.5"
        )}
      />
    </button>
  );
}

const KEY_PAGES: Partial<Record<AiProvider, { url: string; name: string }>> = {
  gemini: { url: "https://aistudio.google.com/apikey", name: "Google AI Studio" },
  openai: { url: "https://platform.openai.com/api-keys", name: "OpenAI" },
};

function KeySetup({ ai, onUpdate, onDone }: Pick<AiPanelProps, "ai" | "onUpdate"> & { onDone: (note: string) => void }) {
  const [key, setKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const page = KEY_PAGES[ai.provider];

  const submit = async () => {
    setChecking(true);
    setError("");
    const apiKey = key.trim();
    const result = await checkAiKey({ ...ai, apiKey });
    setChecking(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onUpdate({ apiKey, enabled: true });
    onDone(result.message);
  };

  return (
    <form
      className="mt-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <ol className="list-decimal space-y-2 pl-5 text-[12px] leading-relaxed text-amber-100/90 marker:font-bold marker:text-honey">
        {ai.provider === "gemini" && page ? (
          <>
            <li>
              Open{" "}
              <a href={page.url} target="_blank" rel="noreferrer" className={linkCls}>
                {page.name}
              </a>{" "}
              and sign in with any Google account. Accept the terms if it asks. The free plan needs no bank card.
            </li>
            <li>
              Google usually makes a key for you. Press the copy icon next to it. If the list is empty, press{" "}
              <b>Create API key</b>, then copy it.
            </li>
          </>
        ) : page ? (
          <li>
            Open{" "}
            <a href={page.url} target="_blank" rel="noreferrer" className={linkCls}>
              {page.name}
            </a>
            , sign in, create a key and copy it. OpenAI charges for use.
          </li>
        ) : (
          <li>Enter your service’s address under “Advanced” below, then copy a key from that service.</li>
        )}
        <li>
          Paste it here and press <b>Check and turn on</b>.
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              type="password"
              aria-label="API key"
              className={cn(inputCls, "min-w-[12rem] flex-1")}
              value={key}
              placeholder="paste your API key"
              autoComplete="off"
              onChange={(e) => setKey(e.target.value)}
            />
            <button
              type="submit"
              disabled={checking || !key.trim()}
              className="rounded-lg bg-honey px-3.5 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {checking ? "Checking…" : "Check and turn on"}
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-1.5 text-[11.5px] text-rose-300">
              {error}
            </p>
          )}
        </li>
      </ol>
      <p className="mt-3 text-[10.5px] leading-relaxed text-amber-200/60">
        A key is like a password: do not share it. It is saved only in this browser.
        {ai.provider === "gemini" && " On the free plan Google may use what you send to improve its products."}
      </p>
    </form>
  );
}

export function AiPanel({ ai, busy, canRead, onUpdate, onRead }: AiPanelProps) {
  const [changingKey, setChangingKey] = useState(false);
  const [note, setNote] = useState("");
  const needsKey = !ai.apiKey || changingKey;

  return (
    <div className="fade-up mt-4 rounded-xl border border-honey/25 bg-honey/[0.04] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-amber-100">
            🧭 {needsKey ? "Set up AI Assist — about 2 minutes, once" : `AI Assist is ${ai.enabled ? "on" : "off"}`}
          </p>
          <p className="mt-1 max-w-xl text-[11.5px] leading-relaxed text-amber-200/70">
            {needsKey
              ? "Most itineraries convert without it. AI helps with layouts the converter cannot read by itself."
              : ai.enabled
                ? "It runs by itself when the converter cannot finish a flight."
                : "Turn it on to let it run when the converter cannot finish a flight."}
          </p>
        </div>
        {!needsKey && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onRead}
              disabled={busy || !canRead}
              className="rounded-lg bg-honey px-3.5 py-2 text-xs font-bold text-amber-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? "Reading…" : "Read with AI now"}
            </button>
            <Switch on={ai.enabled} label="AI Assist" onChange={() => onUpdate({ enabled: !ai.enabled })} />
          </div>
        )}
      </div>

      {needsKey ? (
        <KeySetup
          key={ai.provider}
          ai={ai}
          onUpdate={onUpdate}
          onDone={(message) => {
            setChangingKey(false);
            setNote(message);
          }}
        />
      ) : (
        <>
          {note && <p className="mt-2 text-[11.5px] font-semibold text-emerald-300">✓ {note}</p>}
          <p className="mt-2 text-[10.5px] leading-relaxed text-amber-200/55">
            Names, contacts, booking references and ticket numbers it recognises are removed before sending. A name
            with no label or title may still get through.
          </p>
        </>
      )}

      <details className="mt-3 border-t border-honey/15 pt-2.5">
        <summary className="cursor-pointer select-none text-[11px] text-amber-200/70 hover:text-amber-100">Advanced</summary>
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor="ai-provider">
              Provider
            </label>
            <select
              id="ai-provider"
              className={inputCls}
              value={ai.provider}
              onChange={(e) => {
                const provider = e.target.value as AiProvider;
                // a key belongs to one provider
                onUpdate({ provider, model: defaultModelFor(provider), apiKey: "", enabled: false });
                setNote("");
              }}
            >
              <option value="gemini">Google Gemini (free plan)</option>
              <option value="openai">OpenAI (paid)</option>
              <option value="custom">Custom (OpenAI-compatible)</option>
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="ai-model">
              Model
            </label>
            <input
              id="ai-model"
              className={inputCls}
              value={ai.model}
              placeholder={defaultModelFor(ai.provider)}
              list={ai.provider === "gemini" ? "ai-model-suggestions" : undefined}
              onChange={(e) => onUpdate({ model: e.target.value })}
            />
            <datalist id="ai-model-suggestions">
              {GEMINI_MODEL_SUGGESTIONS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>
          {ai.provider === "custom" && (
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="ai-base-url">
                Service address
              </label>
              <input
                id="ai-base-url"
                className={inputCls}
                value={ai.baseUrl}
                placeholder="https://your-endpoint/v1"
                onChange={(e) => onUpdate({ baseUrl: e.target.value })}
              />
            </div>
          )}
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor="ai-fallback">
              Backup models (optional)
            </label>
            <input
              id="ai-fallback"
              className={inputCls}
              value={ai.fallbackModels ?? ""}
              placeholder="comma separated"
              onChange={(e) => onUpdate({ fallbackModels: e.target.value })}
            />
          </div>
          <div className="flex items-center justify-between gap-3 sm:col-span-2">
            <span className="text-[11.5px] text-amber-200/80">
              Look up missing aircraft and cabins
              <span className="ml-1.5 text-[10.5px] text-amber-200/50">
                {ai.provider === "gemini"
                  ? "(live Google Search needs a paid key; a free key answers from memory)"
                  : "(from the model’s memory)"}
              </span>
            </span>
            <Switch
              on={ai.searchOnline}
              label="Look up missing aircraft and cabins"
              onChange={() => onUpdate({ searchOnline: !ai.searchOnline })}
            />
          </div>
          {ai.apiKey && (
            <div className="flex gap-4 text-[11.5px] sm:col-span-2">
              <button type="button" className={linkCls} onClick={() => setChangingKey((v) => !v)}>
                {changingKey ? "Keep my current key" : "Change key"}
              </button>
              <button
                type="button"
                className="text-rose-200/90 underline underline-offset-2 hover:text-rose-100"
                onClick={() => {
                  onUpdate({ apiKey: "", enabled: false });
                  setChangingKey(false);
                  setNote("");
                }}
              >
                Remove key from this browser
              </button>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
