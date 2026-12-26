# El 3asool Converter 🍯 — Sabre GDS Itinerary Converter

Personal flight-itinerary converter that turns pasted itineraries, e-tickets and screenshots into
accurate, copy-ready Sabre GDS itinerary and sell entries.

Static client-side app: **Vite 7 + React 19 + Tailwind 4**, built into a single self-contained
`dist/index.html` (via `vite-plugin-singlefile`) plus the files in `public/`. There is no server,
no database and no build-time secret — which is exactly why it deploys cleanly on Vercel.

---

## Deploy to Vercel (recommended)

The deployable project lives in the **root of this repository** (the folder containing
`package.json`, `index.html` and `vite.config.ts`).

1. Push this repository to GitHub.
2. In [Vercel](https://vercel.com): **Add New > Project > Import** the repository.
3. **Root Directory**: `./` — do not point it at a subfolder.
4. Leave the build settings alone. `vercel.json` already pins them:

   | Setting | Value |
   |---|---|
   | Framework preset | `Vite` |
   | Install command | `npm ci --include=dev` |
   | Build command | `npm run build` |
   | Output directory | `dist` |
   | Node.js version | `22.x` (from `engines` in `package.json`) |

5. Click **Deploy**. Every later push to `main` publishes a new production deployment.

If you re-import an existing project or the dashboard shows values from a previous attempt, make
the four fields above match exactly — dashboard settings take precedence over `vercel.json`.

### After the first successful build

- **Custom domain**: *Project Settings > Domains*. Then add the environment variable `SITE_URL`
  (e.g. `https://converter.example.com`) so link previews carry an absolute `og:image` and
  canonical URL. Without it, Vercel's own deployment host is used automatically.
- **Vercel's default `.vercel.app` domain is fine for this app** — no env vars, no functions,
  no CORS configuration needed.

### Optional: deploy from the command line

If the remote builder is ever unavailable, this builds the Vercel output locally and uploads it
without re-running a remote build:

```bash
npx vercel@latest login
npx vercel@latest link
npm run deploy:vercel   # = vercel build --prod && vercel deploy --prebuilt --prod
```

### Verify before you push

```bash
npm ci
npm run check   # typecheck + 209 parser assertions + production build
```

---

## Local development

```bash
npm install
npm run dev        # dev server
npm run build      # production build into dist/
npm run preview    # serve the built dist/ locally
```

Scripts: `dev`, `build`, `preview`, `typecheck`, `selftest` (53 parser cases),
`selftest:extra` (156 regression cases), `selftest:formats` (50 pasted layouts plus AI Assist with
simulated replies), `cathaycheck` (end-to-end CX itinerary),
`check` (all of the above plus a production build) and `deploy:vercel`.

The test suites run on the parser alone — no browser, no network — so they are safe to run
before every push. They are intentionally **not** part of `npm run build`, so a flaky test can
never take the deployment down.

---

## Project layout

```
index.html            entry HTML (meta tags, fonts)
src/App.tsx           app state and page layout
src/components/       top bar, output cards, flight editor, AI and learning panels
src/lib/parser.ts     deterministic itinerary parser (entry point)
src/lib/parsing/      its parts: text clean-up, tokens, Sabre/GDS rows, generic reader, directions
src/lib/parsing/flexible.ts  second reader, used when the usual layouts do not fit
src/lib/redact.ts     removes personal details before AI Assist
src/lib/converter.ts  Sabre sell-entry / itinerary formatting
src/lib/ai.ts         optional browser-side AI assist (Gemini / OpenAI / custom)
src/lib/ocr.ts        Tesseract.js OCR for screenshots
src/lib/learning.ts   self-learning rules kept in localStorage
scripts/              parser self-tests (run with npm run selftest)
public/               favicon, webmanifest, social preview
vercel.json           Vercel build + header settings (authoritative)
```

### Why the build tooling sits in `dependencies`

`vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite` and `vite-plugin-singlefile` are
intentionally listed under `dependencies`, not `devDependencies`. Vercel builds with
`NODE_ENV=production`, and npm then omits dev dependencies by default — which is what caused the
earlier `vite: command not found` failures. Please don't "tidy" them away.

## Workspace layout — the whole result on one screen

The UI is built around one goal: **the itinerary you paste and the Sabre result are readable at
100 % browser zoom, without scrolling the page.** On a screen 1024 px or wider the app is a split
workspace; below that it stacks and scrolls as before.

| Area | What it holds |
|---|---|
| Top bar | brand (click it for the full title screen), the Arabic remembrance, `A− / A+` text size, `▤ Split` / `☰ Classic`, `⏎ Wrap`, fullscreen |
| Left pane | the source: paste / drop textarea, screenshot preview, cabin prompt, notes, AI Assist panel — plus the `✏️ EDIT FLIGHTS` tab, which shows the per-flight editor in place of the textarea |
| Right pane | the result: `All` shows itinerary, outbound, inbound and individual together; the other tabs show one section full size. Each card has `Copy`, `⤢` (open it on its own) and the toolbar has `⧉ Copy all 4` |
| Bottom strip | self-learning rules, opening upwards so it never pushes the workspace around |

- **Text size instead of browser zoom** — `A− / A+` steps 90 % · 100 % · 115 % · 135 % and is
  remembered per browser. Only text scales; the boxes stay put, so everything stays on screen.
- **Line wrapping** is on by default (`⏎ Wrap`) so no entry hides behind a sideways scrollbar; turn
  it off for the classic one-entry-per-line look.
- **`☰ Classic`** brings back the original single scrolling column, with the review & edit panel
  inline above the output — nothing was removed from it.
- **`⤢` (top bar)** requests fullscreen; if the browser blocks it (framed previews often do) it
  tells you to use <kbd>F11</kbd> instead.
- Layout preferences live in local storage under `el3asool.view.v2`. They are visual only and never
  touch AI settings, learned rules or the converted output.

## Environment variables

| Name | Where | Purpose |
|---|---|---|
| `SITE_URL` | Vercel env (optional) | Absolute canonical URL + `og:image` host |

Copy `.env.example` to `.env` for local overrides. No other variables exist — AI provider keys are
typed into the app and stored only in that browser's local storage, never in the deployment.

## Setting up AI Assist

Most itineraries convert without AI. For layouts the converter cannot read, press **AI Assist** and follow
the three steps shown there:

1. Open [Google AI Studio](https://aistudio.google.com/apikey) and sign in with a Google account.
2. Copy the key it made for you, or press **Create API key** first.
3. Paste it and press **Check and turn on**. A brand-new key can need about a minute before it works.

AI Assist then runs by itself whenever a flight cannot be finished. Anything it filled in that your text does
not print is listed, so compare it with the source. For a screenshot, **Let AI read the picture** sends the
whole picture, names included. On Google's free plan, what you send may be used to improve Google's products.

## Online aircraft & cabin lookup (AI Assist, opt-in)

When a segment's equipment still shows `---` because the itinerary states no aircraft — or a bare
booking-class letter (e.g. `W`) has no confirmed/learned cabin — you can let AI Assist fill both in:
enable **AI Assist** and, under **Advanced**, **Look up missing aircraft and cabins**. With a Gemini
key the app asks the model in ONE call — using **Google Search grounding**, i.e. a real online check
of the schedule/aircraft for that flight on that date (or of the airline's own published fare chart
for the class letter) — for the operating type and the cabin. Aircraft is mapped to the Sabre
equipment code through the same mapper the local parser uses (airline-specific filings are honored,
e.g. Emirates files the 787-10 as `781`); a found cabin keeps the class letter exactly as printed.
Both are memorized by self-learning (aircraft via flight memory, class letters via the learned
cabin table) so the next conversion needs no AI call. Note: Google Search needs a paid key and is billed
per search; a free key answers from the model's own knowledge; with OpenAI-compatible providers the lookup uses the model's own knowledge
instead (no live search). The lookup makes one attempt per itinerary and never touches segments
already resolved by the local parser, the confirmed/learned cabin tables, the known-flight tables,
or learned corrections.

The default Gemini model is `gemini-3.6-flash` (1M-token context); the Model field suggests other
current Flash models. When a model is overloaded (HTTP 503/429) AI Assist retries with backoff and
across the fallback models before reporting itself temporarily unavailable.

## Browser requirements on the live site

- **HTTPS is required** for Clipboard API access (paste-to-OCR, copy buttons). Vercel provides it.
- **OCR** runs in the browser; Tesseract's worker/WASM/language files load from the jsDelivr CDN on
  first use, so the visitor needs internet access at that moment. Text is never sent anywhere.
- **AI Assist** calls the selected provider directly from the browser; keys live in local storage.
  `src/lib/redact.ts` removes recognised passenger names, contacts, booking references and ticket
  numbers first. It is best-effort: a name printed with no label or title can still get through.
- **Self-learning rules and learned itineraries** are stored in local storage, scoped per domain.

## Moving to a different domain

Local storage does not transfer between origins. Rules learned on `localhost`, a preview URL or an
older domain will not appear on the final domain — start (or re-import) learning on the permanent
production domain.
