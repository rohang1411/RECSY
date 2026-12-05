## 30. Citation Tracing, Provenance Inspector & Artful Decision Explainability Engine (Plan 28)

> **Normative reference:** Full architecture, user experience design, and interaction choreography are specified in [Master Plan 28 (`docs/ImplementationPlans/28. citation-trace-provenance-and-artful-explainability-plan.md`)](../ImplementationPlans/28.%20citation-trace-provenance-and-artful-explainability-plan.md).

### 30.1 Core Philosophy & Trust Calibration

RECSY answers consumer smartphone purchasing questions where users make $1,000 to $2,000 financial commitments. Trust cannot be earned through opaque LLM prose. Plan 28 transforms every citation and recommendation rank into an interactive, visual proof pipeline governed by **Cybernetic Editorial Brutalism**:

1. **Zero-Latency In-Band Delivery:** All retrieved review chunks (~2.8 KB, <800 bytes gzipped) and aspect quotes are pre-computed on the server during the initial turn and delivered directly in the response payload. Hover cards and inspection drawers open with **0ms network latency**.
2. **Progressive Disclosure:** By default, interfaces remain uncluttered and legible. Visual traces and decision engines are accessed on-demand via micro-interactions.
3. **Cybernetic Editorial Aesthetics:** Absolute black (`#000000`), 1px hairlines (`border-outline-variant`), display uppercase (`Hanken Grotesk`), telemetry monospace (`JetBrains Mono`), and vivid solar amber accents (`#d86b38`). Hard zero-radius brutalism (`* { border-radius: 0 !important; }`).

### 30.2 Phone Q&A Provenance Architecture (`/p/[slug]`)

- **Dual-Action Citation Chips (`CitationChip`):**
  - **Click Navigation:** Clicking citation `[1]` navigates directly to the external source in a new tab (YouTube with video timestamp `&t=4m21s`, GSMArena review section, or Reddit thread).
  - **Hover Popover (`CitationPopover`):** Hovering over `[1]` with a 120ms debounce triggers an animated spring card displaying:
    - Platform badge (`[YOUTUBE]`, `[REDDIT]`, `[GSMARENA]`, `[ARTICLE]`).
    - Video playback timestamp (e.g. `4:21`).
    - Author / channel metadata (e.g. `Dave2D`, `MKBHD`, `GSMArena`).
    - Verbatim review excerpt matching the grounded sentence.
    - Hybrid RRF match score.
- **Cybernetic Trigger Bar:** Replaces the legacy `<details>` dropdown with a telemetry status bar:
  `[ ⬡ 8 REVIEWS SEARCHED / 3 CITED / 312ms — INSPECT TRACE ]`.
- **Studio Drawer HUD (`ProvenanceInspectorSheet`):** 680px right-hand slide-over drawer with `[ ⛶ FULL CANVAS / SPLIT ]` toggle and mobile bottom-sheet fallback, featuring 3 view tabs:
  1. **01 // Visual Pipeline DAG (`VisualPipelineDag`):** Interactive SVG graph illustrating the 5-stage retrieval pipeline: Query Embedding (`text-embedding-3-small`, 1536-dim), Dual Wave Retrieval (`pgvector` cosine + FTS), Reciprocal Rank Fusion (`RRF(k=60)`), MMR Diversification (`λ=0.7`), and Grounded Generation (`gemini-2.5-flash`). Clicking any node inspects its operational telemetry and input/output counts.
  2. **02 // Claim Synapse Matrix (`SynapseWireframe`):** Interactive matrix connecting generated answer sentences to verbatim evidence chunks. Hovering a claim highlights grounding sources in solar amber; clicking a source highlights all claims supported by that excerpt.
  3. **03 // Evidence Vault (`EvidenceCard`):** Exhaustive card list of all retrieved review chunks with platform tags, timestamps, relevance bars, and external links.

### 30.3 Recommender Decision Observatory (`/recommend`)

- **`Why Rank #1?` Action Triggers:** Embedded in `RecommendationCard` headers and footers with a glowing pulse pip: `[ ⬡ Why #1? ]` and `[ Trace Decision ]`.
- **Decision Pipeline Subsystems (`RecommenderDecisionPipeline`):**
  1. **Multi-Aspect Equalizer (`AspectEqualizer`):** Audio-graphic equalizer displaying user priority weights ($w_a \in [0, 1]$) multiplied by scorecard aspect scores ($s_a \in [0, 10]$). Clicking an aspect expands reviewer consensus quotes categorized into supporting (green) and dissenting trade-offs (amber).
  2. **Elimination Waterfall (`FunnelWaterfall`):** Visual bar chart tracking candidate pool progression from full catalog (e.g. 52 devices) $\rightarrow$ budget filter (e.g. 24 devices) $\rightarrow$ spec criteria (e.g. 8 devices) $\rightarrow$ top 3 picks.
  3. **Head-to-Head Runner-Up Delta:** Direct comparison between Rank #1 and Rank #2 showing the overall score gap (e.g. `+0.42 / 10 pts`) and key deciding aspect differentiators.

### 30.4 Verified Quality Gates

| Test Suite / Tool           | Command                           | Result                          |
| :-------------------------- | :-------------------------------- | :------------------------------ |
| **TypeScript**              | `pnpm typecheck` (`tsc --noEmit`) | **0 Errors**                    |
| **ESLint**                  | `pnpm eslint ...`                 | **0 Errors, 0 Warnings**        |
| **Plan 28 Targeted Suites** | `pnpm vitest run ...` (6 files)   | **43 / 43 Passed**              |
| **Full Vitest Test Suite**  | `pnpm test` (205 files)           | **1,346 / 1,346 Passed (100%)** |
