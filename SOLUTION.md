# Solution notes: Investment Report Generator

## Run it

1. `npm i` in the repo root.
2. `server/.env` already has the `DATABASE_URL`. Paste a free Gemini key into
   `GEMINI_API_KEY=` ([get one here](https://aistudio.google.com/app/apikey)).
3. `npm run dev` from the repo root, then open http://localhost:5173.

Useful extras:

| Command (from the repo root) | What it does |
| --- | --- |
| `npm test -w server` | 44 tests: analysis, prompt, cache, news client, Gemini client (against a local mock), report flow |
| `npm run preview-prompt -w server -- NR_4 detailed` | Prints the exact system instruction and prompt for a company, built from the live DB and news API, without calling the LLM |

## What the data actually looks like (the README's "Pro tip")

| The brief says | What I found | How the code handles it |
| --- | --- | --- |
| Use "last year's" sales and profit | The table only has **FY2021–FY2023**. It's 2026, so `year = currentYear - 1` returns **no rows**. | Load every year, use the latest available, and tell the LLM the figures are 3 years old ([financialsService.ts](server/services/financialsService.ts)). |
| `sales` and `profit` are numbers (see the model types) | Postgres `NUMERIC` comes back from Sequelize as **strings**: `'500' + '750'` gives `'500750'`. | Parse and validate every row ([financialAnalysis.ts](server/services/financialAnalysis.ts), `normalizeFinancialRows`). |
| "Aggregated" figures | One row per company per year, 3 years each. | Treated as a trend: year-over-year changes, margins, direction. |
| (nothing about units) | No currency or scale anywhere. The README's own example invents `$1250`. | The prompt forbids currency symbols and scale words. |
| The news API "may include more recent sales/profit figures" | Across 250 sampled calls: always `{heading, content}`, exactly 3 articles per company, **no figures**. | A source-precedence rule in the prompt, and any extra API fields are passed to the LLM unchanged, in case figures ever appear. |
| Cache on the "article title" | The field is called `heading`. Articles are undated. Unknown IDs return HTTP 400 `{"error": ...}`. | Validated in [newsService.ts](server/services/newsService.ts). A failed source becomes a note in the prompt, not a crash. |

Each company's 3 articles are one positive, one neutral and one negative. So clicking Generate repeatedly *should* change the recommendation; that's the design.

## How it works

```
POST /api/reports/generate
  └─ reportService.generateReportMarkdown(name, id, type)
       ├─ financialsService ─┐  in parallel; if one fails the report says so
       ├─ newsService ───────┘
       ├─ financialAnalysis   YoY, margins, trends, rule-based rating (pure code)
       ├─ reportPrompt        system instruction + data + Markdown template
       ├─ reportCache         same prompt → reuse the report (bonus)
       └─ llmService          Gemini 3.5 Flash-Lite, falls back to 3.8 Flash on 404/429/5xx
  → { reportMarkdown }        only the cleaned Markdown string
```

| File | Role |
| --- | --- |
| [reportService.ts](server/services/reportService.ts) | Entry point and orchestration. `createReportGenerator(deps)` takes its data sources as parameters, so tests can pass fakes. |
| [financialsService.ts](server/services/financialsService.ts) | DB query via the provided `SalesforceData` model |
| [newsService.ts](server/services/newsService.ts) | News API client (10 s timeout, payload validation) |
| [financialAnalysis.ts](server/services/financialAnalysis.ts) | Cleans rows, computes metrics, rates the financials (no I/O) |
| [reportPrompt.ts](server/services/reportPrompt.ts) | System instruction, prompt builder, templates, output cleanup |
| [reportCache.ts](server/services/reportCache.ts) | In-memory cache with TTL and de-duplication of identical in-flight requests |
| [llmService.ts](server/services/llmService.ts) | `@google/genai` wrapper |

## Context-engineering decisions

- **Code does the math, the LLM does the judgement.** YoY %, margins and trends are computed in code and sent as a ready-made table. The model is told not to recalculate.
- **Consistency comes from the context, not sampling settings.** Google's docs say to leave `temperature`/`top_p`/`top_k` at their defaults on Gemini 3 models; 3.6+ ignore them and will start rejecting them. The README also says to leave `thinkingConfig` unset. So consistency comes from two things:
  - a **rule-based financial rating** computed in code: Strong / Improving / Mixed / Weak, with a one-line reason;
  - a **decision matrix** in the system instruction (rating × news signal → Invest / Don't Invest / Defer). The model's job is to classify the article and explain.
- **Caveats are stated explicitly:** how old the data is ("FY2023 … 3 years before the current year"), unspecified units, and that the news is a single undated article.
- **Untrusted text is fenced off.** The article goes in as JSON and is labelled untrusted, so text in it can't act as instructions.
- **No instructions that don't apply.** Code fills the company name and article heading into the template and picks the right sections when a source is missing.
- **Only Markdown reaches the UI.** Code fences and chatter before or after the report are stripped.
- **Internal errors stay internal.** Failure details go to the server log; the client's report only gets a plain note.

## What the rules should produce for the real data

Real reports aren't verified yet (see the last section). Applying the matrix by hand:

| Company | Rating | Positive article | Neutral article | Negative article |
| --- | --- | --- | --- | --- |
| Blue Cheese Inc | Strong | Retail expansion → **Invest** | Tasting event → **Invest** | Supplier disruption (contained) → **Defer** |
| Quantum Pets | Weak | Canada expansion (uncertain) → Defer / Don't Invest | Innovation award → **Don't Invest** | Product recall → **Don't Invest** |
| EcoFriendship Ltd | Mixed | Major partnership → **Defer** | Packaging redesign → **Defer** | Consecutive losses → **Don't Invest** |
| Neon Robotics | Improving | Automotive pilot → **Invest** | Developer summit → **Defer** | High burn rate (serious) → **Don't Invest** |
| SolarSphere Energy | Strong | Utility contract → **Invest** | Sponsorship → **Invest** | Grid approval delays → **Defer** |
| ByteBites Foods | Weak | New snack line → **Defer** | Marathon sponsorship → **Don't Invest** | Contamination recall → **Don't Invest** |
| AeroCloud Systems | Improving | Airline deal → **Invest** | Aviation expo → **Defer** | 12-hour outage (contained) → **Defer** |
| CrystalWear AR | Weak | Healthcare pilot → **Defer** | Developer program → **Don't Invest** | Privacy breach → **Don't Invest** |
| Harbor AI Logistics | Strong | Port contract → **Invest** | Trade conference → **Invest** | Safety fine (contained) → **Defer** |
| VelvetRide Mobility | Weak | City approval → **Defer** | Flagship store → **Don't Invest** | Battery complaints → **Don't Invest** |

Both README examples match: Blue Cheese with the retail expansion → Invest, and Neon Robotics with the burn rate → Don't Invest.

## Caching (bonus)

- **Key:** SHA-256 of the system instruction plus the prompt. The prompt contains the article heading and content, the figures, the mode and the year. The same article, data and mode give the same key, and therefore the same recommendation.
- **Why hash the whole prompt instead of just the title:** a DB change or a prompt edit then invalidates old reports automatically.
- **Other behavior:**
  - identical requests in flight share one LLM call;
  - failures aren't cached;
  - entries live 24 h, at most 500 of them;
  - it's in memory, so it resets when `tsx watch` restarts the server.
- **Measured on the running app:** 10 identical clicks for Harbor AI cost **2** LLM calls instead of 10. The API rotated through its 3 articles, and one was already cached from an earlier request. By a rough chars÷4 estimate, each call is about 1.2k input tokens (High-level) or 1.5k (Detailed).

## What was and wasn't verified

- ✅ `npm test -w server`: 44/44 pass, and `tsc` is clean.
- ✅ The real `@google/genai` SDK against a local mock of the Gemini REST API. This checks the request shape (system instruction, prompt, API key header, no `thinkingConfig` or `temperature`), the Flash-Lite → 3.8-Flash fallback on 429, and error handling.
- ✅ The full app (Vite + Express) against the **live DB and live news API**, with a local stand-in for Gemini:
  - all 20 requests (10 companies × 2 modes) returned only `{ reportMarkdown }`;
  - both report modes render correctly in the UI;
  - unknown company → "Defer, no data" without calling the LLM;
  - bad report type → 500 from the existing controller.
- ⚠️ **Not verified: real Gemini output.** There was no API key on this machine. Add your key, generate a few reports and compare them against the table above. The model names come from the README.

## Changes outside `reportService.ts`

- New files: the services listed above, `server/tests/*`, `server/scripts/previewPrompt.ts`, `server/.env.example`.
- `server/package.json`: added the `@google/genai` dependency and the `test` and `preview-prompt` scripts.
- `public/src/index.css`: about 10 lines of table styling. The provided UI renders GFM tables with no padding. This is optional and safe to revert.

## Troubleshooting

- **The UI shows "Failed to generate report".** The existing controller hides the reason. Check the server terminal for `[report] … failed: <reason>`. It's usually a missing `GEMINI_API_KEY` or an exhausted quota.
- **HTTP 429.** The code already retries once on `gemini-3.8-flash`. If both models are out of quota, wait for the free-tier window to reset.

## Things to try while reviewing

1. Run `npm run preview-prompt -w server -- EF_3 detailed`. Read exactly what the model sees and ask whether anything is missing or noisy.
2. Delete the decision matrix from `SYSTEM_INSTRUCTION`, restart, and click the same company a few times. How stable are the recommendations now?
3. Remove the "never add a currency symbol" rule and see whether `$` creeps back in, as in the README's example.
