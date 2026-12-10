import { InternalRefreshButton } from '@/app/internal/_components/internal-refresh-button';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, Database, GitBranch, Layers, Sparkles } from 'lucide-react';

import { LlmPerformance } from '@/app/internal/pipeline/_components/llm-performance';
import { LlmUsageMonitor } from '@/app/internal/pipeline/_components/llm-usage-monitor';
import { SectionHint } from '@/app/internal/pipeline/_components/section-hint';
import { SystemIntegrityRadar } from './_components/system-integrity-radar';
import {
  loadCommandCenterDatabaseSummary,
  type CommandCenterDatabaseSummary,
} from '@/services/internal/database-dashboard';
import { loadLlmPerformance } from '@/services/internal/llm-performance';
import { loadLlmUsageMonitorData } from '@/services/internal/llm-usage-monitor';
import { summarizeVerifiedDailyQuota } from '@/services/internal/gemini-quota-summary';
import {
  loadCommandCenterIngestionSummary,
  type PhoneIngestionSummary,
} from '@/services/internal/phone-ingestion-dashboard';
import { loadAllUnifiedPipelineRuns } from '@/services/internal/pipeline-run-monitor';
import {
  runSystemIntegrityAudit,
  FALLBACK_INTEGRITY_REPORT,
} from '@/services/internal/integrity-audit';

import type { LlmUsageMonitorData } from '@/services/internal/llm-usage-monitor';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Command Center | RECSY',
  description:
    'Central operations hub and dashboard for RECSY database, Gemini quota, and automated pipelines.',
};

const FALLBACK_DB_DATA: CommandCenterDatabaseSummary = {
  summary: {
    totalActivePhones: 0,
    totalCandidates: 0,
    promotedCount: 0,
    blockedCount: 0,
    pendingCount: 0,
    queuedCount: 0,
    inPipelineCount: 0,
    archivedCount: 0,
  },
  topBlockedReason: 'None',
};

const FALLBACK_INGESTION_SUMMARY: PhoneIngestionSummary = {
  totalActivePhones: 0,
  completedCount: 0,
  pendingCount: 0,
  queuedCount: 0,
  quotaExhaustedCount: 0,
  emptyCorpusCount: 0,
  failedCount: 0,
  scorecardMissingCount: 0,
  overdueCount: 0,
  neverScheduledCount: 0,
  totalChunks: 0,
  totalSources: 0,
  avgChunksPerPhone: 0,
  completionPercentage: 0,
};

const FALLBACK_LLM_USAGE: LlmUsageMonitorData = {
  googleQuota: {
    status: 'error',
    message: 'Quota monitoring unavailable.',
    rows: [],
    fetchedAt: new Date().toISOString(),
    resetAt: new Date().toISOString(),
    projects: [],
  },
  localQuota: {
    callsToday: 0,
    inputTokensToday: 0,
    outputTokensToday: 0,
    dailyLimitPerKey: null,
    totalDailyLimit: null,
    remainingCallsToday: null,
    keysBreakdown: [],
  },
  configuredKeyCount: 0,
  topAreas: [],
  recentEvents: [],
  modelMix: [],
  totals: {
    calls7d: 0,
    inputTokens7d: 0,
    outputTokens7d: 0,
    cacheEntries: 0,
    cacheHits: 0,
  },
};

function statusTone(status: string) {
  const s = status.toLowerCase();
  if (s === 'success' || s === 'completed' || s === 'done') return 'text-[#39ff88]';
  if (s === 'failed' || s === 'error') return 'text-[#ff3b30]';
  if (s === 'running' || s === 'in_progress') return 'text-[#ff9f1c]';
  return 'text-[#ffe45e]';
}

interface PageProps {
  readonly searchParams?: Promise<Readonly<Record<string, string | string[] | undefined>>>;
}

export default async function CommandCenterPage({ searchParams }: PageProps = {}) {
  const params = searchParams ? await searchParams : {};
  const forceRefresh = Boolean(
    params.refresh && params.refresh !== '0' && params.refresh !== 'false',
  );

  // Give canonical inventory reads priority over optional usage and run telemetry.
  const [dbDataResult] = await Promise.allSettled([
    loadCommandCenterDatabaseSummary({ forceRefresh }),
  ]);
  const [
    llmUsageResult,
    llmPerformanceResult,
    allRunsResult,
    ingestionSummaryResult,
    integrityAuditResult,
  ] = await Promise.allSettled([
    loadLlmUsageMonitorData({ forceRefresh }),
    loadLlmPerformance(),
    loadAllUnifiedPipelineRuns({ forceRefresh }),
    loadCommandCenterIngestionSummary({ forceRefresh }),
    runSystemIntegrityAudit(),
  ]);

  const dbData = dbDataResult.status === 'fulfilled' ? dbDataResult.value : FALLBACK_DB_DATA;
  const llmUsage =
    llmUsageResult.status === 'fulfilled' ? llmUsageResult.value : FALLBACK_LLM_USAGE;
  const allRuns = allRunsResult.status === 'fulfilled' ? allRunsResult.value : [];
  const ingestionSummary =
    ingestionSummaryResult.status === 'fulfilled'
      ? ingestionSummaryResult.value
      : FALLBACK_INGESTION_SUMMARY;
  const integrityReport =
    integrityAuditResult.status === 'fulfilled'
      ? integrityAuditResult.value
      : FALLBACK_INTEGRITY_REPORT;

  const { summary, topBlockedReason } = dbData;
  const inventoryAvailable = dbDataResult.status === 'fulfilled';
  const activePhoneCount = inventoryAvailable
    ? summary.totalActivePhones
    : ingestionSummaryResult.status === 'fulfilled'
      ? ingestionSummary.totalActivePhones
      : null;
  const telemetryPartial =
    !inventoryAvailable ||
    llmUsageResult.status === 'rejected' ||
    allRunsResult.status === 'rejected' ||
    ingestionSummaryResult.status === 'rejected' ||
    llmUsage.googleQuota.status !== 'ok';
  const recentRuns = allRuns.slice(0, 6);

  const verified = summarizeVerifiedDailyQuota(llmUsage.googleQuota);
  const dailyRemaining = verified.remaining ?? llmUsage.localQuota.remainingCallsToday;
  const isQuotaVerified = verified.remaining !== null;

  return (
    <main className="px-grid-margin min-w-0 flex-1 py-10">
      {/* Header */}
      <header className="accent-hairline border-outline-variant mb-6 flex flex-col gap-6 border-b pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="heading-scanline font-display text-gradient-accent-edge text-5xl leading-none font-extrabold tracking-normal uppercase sm:text-7xl">
            Command Center
          </h1>
          <p className="text-muted-foreground mt-3 font-mono text-xs tracking-[0.16em] uppercase">
            Operational hub for catalog inventory, Gemini budget, and pipeline telemetry
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-primary inline-flex items-center gap-2 font-mono text-xs tracking-[0.14em] uppercase">
            <span className="status-dot text-accent" data-state="running" />
            Telemetry: {telemetryPartial ? 'Partial' : 'Available'}
          </div>
          <InternalRefreshButton label={forceRefresh ? 'Refreshed' : 'Refresh'} />
          <span className="border-outline-variant text-muted-foreground border px-2.5 py-1 font-mono text-xs">
            v2.0.4
          </span>
        </div>
      </header>

      {!inventoryAvailable ? (
        <p role="alert" className="mt-4 border border-[#ff9f1c]/30 p-3 text-sm text-[#ff9f1c]">
          Catalog summary unavailable. Candidate totals are unknown; active-phone counts use
          verified ingestion data when available.
        </p>
      ) : null}

      {/* Top High-Level Metrics - Clickable Drill-Down Cards */}
      <section className="border-outline-variant bg-outline-variant mt-8 grid gap-px border md:grid-cols-2 xl:grid-cols-4">
        <Link
          href="/internal/database?view=catalog&status=promoted#catalog-table"
          className="group bg-background hover:bg-surface-container/30 relative block cursor-pointer overflow-hidden p-6 transition-colors"
        >
          <div className="flex items-center justify-between">
            <p className="meta-label">Phones active</p>
            <ArrowRight
              className="text-muted-foreground group-hover:text-accent size-3.5 transition-all group-hover:translate-x-0.5"
              aria-hidden
            />
          </div>
          <p className="font-display text-gradient-steel mt-4 text-5xl leading-none font-extrabold">
            {activePhoneCount === null ? 'Unknown' : activePhoneCount.toLocaleString('en-US')}
          </p>
          <p className="text-muted-foreground group-hover:text-primary mt-2 text-sm transition-colors">
            Active catalog devices (click to view)
          </p>
          <span className="font-display text-primary/5 pointer-events-none absolute -right-2 bottom-1 text-[112px] leading-none">
            []
          </span>
        </Link>

        <Link
          href="/internal/database?view=catalog&status=all#catalog-table"
          className="group bg-background hover:bg-surface-container/30 relative block cursor-pointer overflow-hidden p-6 transition-colors"
        >
          <div className="flex items-center justify-between">
            <p className="meta-label">Candidate queue</p>
            {summary.blockedCount > 0 ? (
              <span className="border border-[#ff3b30]/30 bg-[#ff3b30]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#ff3b30]">
                {summary.blockedCount} blocked
              </span>
            ) : (
              <ArrowRight
                className="text-muted-foreground group-hover:text-accent size-3.5 transition-all group-hover:translate-x-0.5"
                aria-hidden
              />
            )}
          </div>
          <p className="font-display text-gradient-steel mt-4 text-5xl leading-none font-extrabold">
            {inventoryAvailable ? summary.totalCandidates.toLocaleString('en-US') : '--'}
          </p>
          <p className="text-muted-foreground group-hover:text-primary mt-2 text-sm transition-colors">
            {inventoryAvailable
              ? `${summary.pendingCount} pending, ${summary.queuedCount} queued, ${summary.blockedCount} blocked`
              : 'Catalog query unavailable'}
          </p>
          <span className="font-display text-primary/5 pointer-events-none absolute -right-2 bottom-1 text-[112px] leading-none">
            &#123;&#125;
          </span>
        </Link>

        <Link
          href="#gemini-quota-rail"
          className="group bg-background hover:bg-surface-container/30 relative block cursor-pointer overflow-hidden p-6 transition-colors"
        >
          <div className="flex items-center justify-between">
            <p className="meta-label">Gemini quota remaining</p>
            <ArrowRight
              className="text-muted-foreground group-hover:text-accent size-3.5 transition-all group-hover:translate-x-0.5"
              aria-hidden
            />
          </div>
          <p className="font-display text-gradient-steel mt-4 text-5xl leading-none font-extrabold text-[#39ff88]">
            {dailyRemaining === null ? '--' : dailyRemaining.toLocaleString('en-US')}
          </p>
          <p className="text-muted-foreground group-hover:text-primary mt-2 text-sm transition-colors">
            {llmUsage.configuredKeyCount} active{' '}
            {llmUsage.configuredKeyCount === 1 ? 'key' : 'keys'}{' '}
            {isQuotaVerified ? '(verified GCP quota)' : '(ledger tracking)'}
          </p>
          <span className="font-display text-primary/5 pointer-events-none absolute -right-2 bottom-1 text-[112px] leading-none">
            ()
          </span>
        </Link>

        <Link
          href="/internal/pipelines#pipeline-runs-table"
          className="group bg-background hover:bg-surface-container/30 relative block cursor-pointer overflow-hidden p-6 transition-colors"
        >
          <div className="flex items-center justify-between">
            <p className="meta-label">Automated pipeline runs</p>
            <ArrowRight
              className="text-muted-foreground group-hover:text-accent size-3.5 transition-all group-hover:translate-x-0.5"
              aria-hidden
            />
          </div>
          <p className="font-display text-gradient-steel mt-4 text-5xl leading-none font-extrabold">
            {allRuns.length.toLocaleString('en-US')}
          </p>
          <p className="text-muted-foreground group-hover:text-primary mt-2 text-sm transition-colors">
            Across 5 engines (Catalog, Ingest, Score, CI)
          </p>
          <span className="font-display text-primary/5 pointer-events-none absolute -right-2 bottom-1 text-[112px] leading-none">
            ##
          </span>
        </Link>
      </section>

      {/* Ingestion Fleet Readiness Bar */}
      <section className="border-outline-variant bg-surface-container/20 mt-8 border p-6 backdrop-blur-md">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4">
            <div className="border border-[#39ff88]/40 bg-[#39ff88]/10 p-3 text-[#39ff88]">
              <Layers className="size-6" aria-hidden />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs font-bold tracking-[0.14em] text-[#39ff88] uppercase">
                  Phone Ingestion & Corpus Readiness
                </span>
                <span className="border border-[#39ff88]/30 bg-[#39ff88]/10 px-2 py-0.5 font-mono text-[10px] font-bold text-[#39ff88]">
                  {ingestionSummary.completionPercentage}% Fleet Ready
                </span>
              </div>
              <h2 className="font-display text-primary mt-1 text-2xl font-bold uppercase">
                {ingestionSummary.completedCount} of {ingestionSummary.totalActivePhones} Phones
                Ingested
              </h2>
              <p className="text-muted-foreground mt-1 text-xs">
                {ingestionSummary.pendingCount > 0
                  ? `${ingestionSummary.pendingCount} active phones pending review evidence chunks or aspect scorecards.`
                  : 'All active catalog phones have complete review corpus evidence and synthesized aspect scorecards.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-3 font-mono text-xs">
              <div className="border-outline-variant bg-background border px-3 py-2">
                <span className="text-muted-foreground block text-[10px] uppercase">
                  Corpus Chunks
                </span>
                <span className="text-primary text-sm font-bold">
                  {ingestionSummary.totalChunks.toLocaleString('en-US')}
                </span>
              </div>
              <Link
                href="/internal/database?view=ingestion&status=pending#ingestion-table"
                className="border-outline-variant bg-background hover:border-accent border px-3 py-2 transition-colors"
              >
                <span className="text-muted-foreground block text-[10px] uppercase">
                  Pending Queue
                </span>
                <span
                  className={`text-sm font-bold ${
                    ingestionSummary.pendingCount > 0 ? 'text-[#ffe45e]' : 'text-[#39ff88]'
                  }`}
                >
                  {ingestionSummary.pendingCount}
                </span>
              </Link>
            </div>

            <Link
              href="/internal/database?view=ingestion#ingestion-table"
              className="flex items-center gap-2 border border-[#39ff88]/50 bg-[#39ff88]/10 px-4 py-3 font-mono text-xs font-semibold tracking-[0.14em] text-[#39ff88] uppercase transition-colors hover:bg-[#39ff88]/20"
            >
              <span>Inspect Ingestion Diagnostics</span>
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </div>

        {/* Visual Progress Line */}
        <div className="bg-surface-container mt-5 h-1.5 w-full overflow-hidden">
          <div
            className="h-full bg-[#39ff88] transition-all duration-500"
            style={{ width: `${ingestionSummary.completionPercentage}%` }}
          />
        </div>
      </section>

      {/* System Integrity & Consistency Radar (WP-07) */}
      <section className="mt-8" aria-label="System Integrity Radar">
        <SystemIntegrityRadar report={integrityReport} />
      </section>

      {/* Workspace Hub Cards */}
      <div className="mt-8">
        <SectionHint label="Command Center Workspaces">
          Dedicated workspaces for catalog inventory, per-device inspection, and pipeline telemetry.
        </SectionHint>
        <div className="mt-4 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {/* Card 1: Database Dashboard */}
          <Link
            href="/internal/database"
            className="group border-outline-variant bg-background hover:border-accent flex flex-col justify-between border p-6 transition-all"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="border-accent/40 bg-accent/10 text-accent flex size-10 items-center justify-center border">
                  <Database className="size-5" aria-hidden />
                </span>
                <span className="text-muted-foreground font-mono text-[11px] uppercase">
                  {inventoryAvailable
                    ? `${summary.totalCandidates} records`
                    : 'Record count unavailable'}
                </span>
              </div>
              <h2 className="text-primary font-display group-hover:text-accent mt-5 text-2xl font-bold uppercase transition-colors">
                Database Dashboard
              </h2>
              <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                {inventoryAvailable
                  ? `${summary.promotedCount} promoted, ${summary.blockedCount} blocked.`
                  : 'Catalog summary unavailable.'}{' '}
                {ingestionSummaryResult.status === 'fulfilled'
                  ? `${ingestionSummary.completedCount}/${ingestionSummary.totalActivePhones} phones ingested.`
                  : 'Ingestion summary unavailable.'}
              </p>
              {summary.blockedCount > 0 ? (
                <div className="mt-4 border border-[#ff3b30]/30 bg-[#ff3b30]/5 p-2.5 text-xs">
                  <span className="font-mono font-semibold text-[#ff3b30]">Top block reason:</span>{' '}
                  <span className="text-muted-foreground">{topBlockedReason}</span>
                </div>
              ) : null}
            </div>

            <div className="border-outline-variant text-accent group-hover:text-primary mt-6 flex items-center justify-between border-t pt-4 font-mono text-xs tracking-[0.14em] uppercase">
              <span>Inspect Database & Ingestion</span>
              <ArrowRight
                className="size-4 transition-transform group-hover:translate-x-1"
                aria-hidden
              />
            </div>
          </Link>

          {/* Card 2: Lifecycle Explorer */}
          <Link
            href="/internal/lifecycle"
            className="group border-outline-variant bg-background hover:border-accent flex flex-col justify-between border p-6 transition-all"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="flex size-10 items-center justify-center border border-[#00d2ff]/40 bg-[#00d2ff]/10 text-[#00d2ff]">
                  <Layers className="size-5" aria-hidden />
                </span>
                <span className="text-muted-foreground font-mono text-[11px] uppercase">
                  Per-Device Probe
                </span>
              </div>
              <h2 className="text-primary font-display group-hover:text-accent mt-5 text-2xl font-bold uppercase transition-colors">
                Lifecycle Explorer
              </h2>
              <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                Interactive 3-stage schematic probe: inspect per-device raw source capture, chunk
                tokens, aspect synthesis radar, and recommendation query matching.
              </p>
              <div className="border-outline-variant bg-surface-container/40 text-muted-foreground mt-4 border p-2.5 font-mono text-xs">
                Includes Chunk Workbench & evidence density metrics
              </div>
            </div>

            <div className="border-outline-variant group-hover:text-primary mt-6 flex items-center justify-between border-t pt-4 font-mono text-xs tracking-[0.14em] text-[#00d2ff] uppercase">
              <span>Probe Device Lifecycle</span>
              <ArrowRight
                className="size-4 transition-transform group-hover:translate-x-1"
                aria-hidden
              />
            </div>
          </Link>

          {/* Card 3: Pipeline Runs & Logs */}
          <Link
            href="/internal/pipelines"
            className="group border-outline-variant bg-background hover:border-accent flex flex-col justify-between border p-6 transition-all"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="flex size-10 items-center justify-center border border-[#39ff88]/40 bg-[#39ff88]/10 text-[#39ff88]">
                  <GitBranch className="size-5" aria-hidden />
                </span>
                <span className="text-muted-foreground font-mono text-[11px] uppercase">
                  5 Engines
                </span>
              </div>
              <h2 className="text-primary font-display group-hover:text-accent mt-5 text-2xl font-bold uppercase transition-colors">
                Pipeline Runs & Logs
              </h2>
              <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                Detailed run telemetry, data output verification (&quot;did it get the right
                data?&quot;), and exact script error terminal traces for debugging failures.
              </p>
              <div className="border-outline-variant bg-surface-container/40 text-muted-foreground mt-4 border p-2.5 font-mono text-xs">
                Features copyable CLI commands for instant local reproduction
              </div>
            </div>

            <div className="border-outline-variant group-hover:text-primary mt-6 flex items-center justify-between border-t pt-4 font-mono text-xs tracking-[0.14em] text-[#39ff88] uppercase">
              <span>View Execution Logs</span>
              <ArrowRight
                className="size-4 transition-transform group-hover:translate-x-1"
                aria-hidden
              />
            </div>
          </Link>

          {/* Card 4: Simulation Studio */}
          <Link
            href="/internal/eval?tab=simulation"
            className="group border-outline-variant bg-background hover:border-accent flex flex-col justify-between border p-6 transition-all"
          >
            <div>
              <div className="flex items-center justify-between">
                <span className="flex size-10 items-center justify-center border border-orange-500/40 bg-orange-500/10 text-orange-400">
                  <Sparkles className="size-5" aria-hidden />
                </span>
                <span className="text-muted-foreground font-mono text-[11px] uppercase">
                  Simulation Studio
                </span>
              </div>
              <h2 className="text-primary font-display group-hover:text-accent mt-5 text-2xl font-bold uppercase transition-colors">
                Simulation Studio
              </h2>
              <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
                Side-by-side golden query simulator that runs the real answer pipeline and reports
                measured stage timings. Ablations: none measured yet.
              </p>
              <div className="border-outline-variant bg-surface-container/40 text-muted-foreground mt-4 border p-2.5 font-mono text-xs">
                Golden fixtures: recommender personas and Q&amp;A cases
              </div>
            </div>

            <div className="border-outline-variant group-hover:text-primary mt-6 flex items-center justify-between border-t pt-4 font-mono text-xs tracking-[0.14em] text-orange-400 uppercase">
              <span>Launch Simulator</span>
              <ArrowRight
                className="size-4 transition-transform group-hover:translate-x-1"
                aria-hidden
              />
            </div>
          </Link>
        </div>
      </div>

      {/* Dual-Rail Gemini Quota Monitor */}
      <LlmUsageMonitor data={llmUsage} />

      {llmPerformanceResult.status === 'fulfilled' ? (
        <LlmPerformance {...llmPerformanceResult.value} />
      ) : null}

      {/* Recent Pipeline Activity Overview */}
      <section className="border-outline-variant bg-background mt-12 border">
        <div className="border-outline-variant flex flex-col gap-2 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <SectionHint label="Recent pipeline executions">
              Latest runs across all automated engines. For complete data outputs and terminal error
              traces, open the Pipeline Runs workspace.
            </SectionHint>
            <h2 className="text-primary font-display mt-2 text-xl font-bold uppercase">
              Recent Automated Pipeline Activity
            </h2>
          </div>
          <Link
            href="/internal/pipelines"
            className="border-outline text-primary hover:border-accent hover:text-accent inline-flex items-center gap-2 border px-4 py-2 font-mono text-[11px] tracking-[0.14em] uppercase transition-colors"
          >
            <span>View All Runs & Terminal Traces</span>
            <ArrowRight className="size-3" aria-hidden />
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr className="border-outline-variant bg-surface-container/30 border-b">
                {['Pipeline Execution', 'Status', 'Data Summary / Outcome', 'Started'].map(
                  (heading) => (
                    <th
                      key={heading}
                      className="border-outline-variant text-muted-foreground border-r p-3.5 font-mono text-[11px] font-normal tracking-[0.16em] uppercase last:border-r-0"
                    >
                      {heading}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {recentRuns.map((run) => (
                <tr
                  key={run.id}
                  className="border-outline-variant hover:bg-surface-container/50 border-b transition-colors last:border-b-0"
                >
                  <td className="border-outline-variant border-r p-4">
                    <div className="flex items-center gap-2.5">
                      <span className="border-outline-variant bg-surface-container/60 border px-1.5 py-0.5 font-mono text-[9px] uppercase">
                        {run.engine}
                      </span>
                      <Link
                        href={`/internal/pipelines?search=${encodeURIComponent(run.label)}`}
                        className="text-primary hover:text-accent text-sm font-semibold transition-colors"
                      >
                        {run.label}
                      </Link>
                    </div>
                  </td>
                  <td className="border-outline-variant border-r p-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1.5 font-mono text-xs font-semibold ${statusTone(run.status)}`}
                    >
                      <span className="status-dot size-2.5" data-state={run.status.toLowerCase()} />
                      {run.status}
                    </span>
                  </td>
                  <td className="border-outline-variant text-muted-foreground max-w-md truncate border-r p-4 text-xs">
                    {run.outputSummary ?? run.detail}
                  </td>
                  <td className="text-muted-foreground p-4 font-mono text-xs whitespace-nowrap">
                    {run.startedAt ?? 'unknown'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
