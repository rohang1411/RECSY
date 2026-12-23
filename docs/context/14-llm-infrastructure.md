## 14. LLM Infrastructure

### Provider abstraction & Model Gateway

[`src/services/llm/types.ts`](../../src/services/llm/types.ts) defines `LlmProvider`. Feature code **never** imports concrete providers. All calls are routed through the unified Model Gateway (`src/services/llm/gateway/`):

```
LlmProvider
  └── ModelGatewayProvider (decorator, multi-provider routing & cascade)
        ├── ModelRouter (zero-token complexity classifier & candidate resolver)
        ├── CascadeExecutor (two-tier speculative cascade with key rotation)
        ├── KeyPoolRegistry (virtual key pool across Groq, Cerebras, NVIDIA, GitHub, Gemini)
        ├── MultiProviderQuotaGovernor (client-side RPM/TPM pacing & RPD daily caps)
        ├── CircuitBreakerRegistry (per-provider failure tracking & cooldown)
        ├── OpenAiCompatibleAdapter (Groq, Cerebras, NVIDIA NIM, GitHub Models, OpenRouter)
        ├── GeminiProvider (native Google AI Studio integration with multi-key rotation)
        └── CachedLlmProvider (decorator, sha256-keyed Postgres cache)
```

### Execution Tiers & Model Candidate Pools

Tasks are classified dynamically by semantic complexity into three execution tiers, utilizing 100% free-tier provider quotas:

| Execution Tier     | Primary Task Types                                                                     | Preferred Candidate Models                                                                                                                                                              | Rationale & Context Window                                                                                                     |
| :----------------- | :------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| **Fast Tier**      | Phone spec extraction, HTML parsing, requirement parsing                               | 1. Groq (`llama-3.1-8b-instant`)<br>2. Cerebras (`llama3.1-8b`)<br>3. Gemini (`gemini-3-flash-preview`)                                                                                 | Ultra-low latency (~120–250ms), 100% free-tier quotas (Groq: 14.4k RPD / 30 RPM; Cerebras: 5k RPD). Preserves reasoning quota. |
| **Balanced Tier**  | Phone Q&A search, grounded synthesis, aspect scorecards, source disambiguation         | 1. Gemini (`gemini-3-flash-preview`)<br>2. Groq (`llama-3.3-70b-versatile`)<br>3. NVIDIA NIM (`meta/llama-3.3-70b-instruct`)<br>4. GitHub Models (`gpt-4o-mini`)                        | High-reasoning conversational responses, 1M context window fallback, zero hallucinations.                                      |
| **Reasoning Tier** | Complex user constraint trade-offs, ranker tie-breaking, evaluation sweeps (`NDCG@10`) | 1. Gemini (`gemini-2.5-pro`)<br>2. NVIDIA NIM (`deepseek-ai/deepseek-r1`)<br>3. Groq (`llama-3.3-70b-versatile`)<br>4. GitHub Models (`Meta-Llama-3.1-70B-Instruct`)<br>5. Gemini Flash | Deep multi-step reasoning, chain-of-thought analysis for conflicting constraints.                                              |
| **Embeddings**     | Semantic vector search, catalog spec embeddings                                        | `gemini-embedding-001`                                                                                                                                                                  | Locked to 768 dimensions (Matryoshka truncation) matching `chunks.embedding` pgvector index.                                   |

### Dynamic Model Router (`src/services/llm/gateway/router.ts`)

- **Zero-Token Latency Overhead:** Operates in pure TypeScript memory in **`0.025 ms`** (verified by 1,000-call microbenchmarks in `router-performance.test.ts`). Routing overhead constitutes `< 0.002%` of request time.
- **Word-Boundary Conflict Matching:** Utilizes linear-time regex `\b(?:but|however|prefer|preferred|preference|trade-off|tradeoff|compromise|instead\s+of|versus|vs\.?)\b/gi` and distinct `Set` token counting. Completely eliminates false-positive substring escalations on words like `"button"`, `"attribute"`, `"canvas"`, and `"devs"`.
- **Context Window Guard:** Automatically estimates token requirements (`Math.ceil(chars / 3.5)`). If prompt tokens exceed a candidate's context window (e.g. 48,000 char prompt exceeds Cerebras 8,192 token limit), the router skips small-context models in favor of 128k (Groq) or 1M (Gemini) models, preventing HTTP 400 rejection.
- **User Mode Override:** Users can toggle `userMode: 'fast'` (caps score to fast tier, preserving reasoning quota) or `userMode: 'deep'` (forces reasoning tier with Gemini Pro / DeepSeek-R1).

### Virtual Key Pool & Quota Governor (`quota-governor.ts`, `key-pool.ts`)

- **Multi-Key Provider Pools:** Tracks multiple API keys per provider (`GROQ_API_KEY`, `GROQ_API_KEY_2`, `NVIDIA_NIM_API_KEY`, `NVIDIA_NIM_API_KEY_2`, `GEMINI_API_KEY_1..6`).
- **Multi-Key In-Provider Rotation:** If Key 1 of Groq hits an HTTP 429 rate limit, the cascade executor rotates to Key 2 before escalating to the next candidate provider.
- **Client-Side Pacing & Daily Budgets:** Enforces RPM/TPM sliding window rate limits and daily RPD quotas, preemptively stalling micro-bursts to prevent provider lockouts.

### Circuit Breaker Registry (`circuit-breaker.ts`)

- **Tripping Threshold:** 3 consecutive failures transitions a provider to `OPEN`.
- **Cooldown Window:** 60-second cooldown period before allowing a single probe request in `HALF_OPEN`.
- **Graceful Failover:** When all primary candidates fail or trip breakers, the router initiates a 3-tier fallback terminating in the baseline Gemini safety net.

### Two-Tier Speculative Cascade (`cascade-executor.ts`)

- **Speculative Fast Execution:** Fast structured queries execute on cheap models (Groq 8B). If output confidence is `< 0.65`, the request speculatively escalates to balanced/reasoning tier.
- **Resilient JSON Stripper (`json-sanitizer.ts`):** Strips conversational markdown code fences, comments, and unclosed JSON strings before Zod schema validation.

### User Bring-Your-Own-Key (BYOK) & Privacy

- Users can supply personal API keys (Gemini, Groq, NVIDIA NIM, OpenAI, OpenRouter) via the Settings UI (`/settings`).
- Keys are stored strictly in client `localStorage` and sent per-request via headers (`x-recsy-user-key`, `x-recsy-user-provider`).
- Zero persistence in database; keys are permanently redacted in Pino logging traces.

### Cache policy

- `chat` and `structured` results cached keyed on `sha256(model || canonical_messages || temperature || maxOutputTokens || extras)`.
- Hit refreshes `hits++` and `last_hit_at` for observability.
- Cached `structured` payloads re-validated on read; schema change invalidates.
- `chatStream` and `embed` bypass cache (complexity vs savings).

### Budget guard-rails

- **Zero-thinking budget on structured extractions (`thinkingBudget: 0`):** Next-generation preview reasoning models (`gemini-3-flash-preview`, `gemini-2.5-*`) allocate deep internal chain-of-thought tokens by default. On factual schema extractions (e.g. Wikipedia infobox wikitext → `PhoneSpec`), thinking tokens wasted 5,750+ tokens per call (94% of token budget), caused `finishReason: 'length'` JSON truncation, and increased latency from <1s to 30s+. In `src/services/llm/gemini.ts`, `GeminiProvider.structured` sets `providerOptions: { google: { thinkingConfig: { thinkingBudget: 0 } } }`, eliminating wasteful reasoning tokens completely.
- **Deterministic-first spec projection:** Structured catalog adapters (Wikipedia infobox, OEM pages) run deterministic regex parsing and project through `projectPhoneSpec(..., { allowEstimatedLaunchSpecs: true, brand })` before attempting an LLM call. Day-zero flagships with keynote-withheld specs promote with **zero LLM spend**.
- **Multi-key rotation on 429:** `GeminiProvider` cycles through `GEMINI_API_KEY`, `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, `GEMINI_API_KEY_4` upon hitting rate limits (`RESOURCE_EXHAUSTED` / HTTP 429).
- **Client-side token-bucket governor:** `GeminiRequestGovernor` enforces pacing (`GEMINI_RATE_LIMIT_PROFILE=google_ai_studio_free`) to prevent burst traffic from tripping server-side free-tier limits (5 RPM / 15 RPM).
- **Prompt-level numeric rounding:** Structured prompts explicitly instruct the model to round numeric dimensions, weights, and screen sizes to at most 2 decimal places, preventing floating-point overflow and repeating decimal loops.
- `LLM_CACHE_ENABLED=true` by default (sha256-keyed in Postgres).
- All LLM calls observable via `pino` logs (`tokensIn`, `tokensOut`, `model`, `latencyMs`) and recorded in `llm_usage_events`.

### Changes from Plan 35

- Feature code names a task class on every chat and structured call; the gateway routes by it and never guesses from labels.
- Each model call emits an OpenTelemetry GenAI span with token counts and an estimated cost. The price table is not verified.
- `CHAT_SHORT_CITATION_IDS` (default off) shows the model short positions instead of chunk ids and expands them on the way back.
- The query-embedding cache key is Unicode-normalised with collapsed whitespace.
