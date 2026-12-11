/** <!-- not-a-metric:file --> Column names and fixture values only; no measurement is stated here.
 * Latency, first-token time and cost per feature, from recorded model calls (Plan 35 WP-31).
 *
 * Contents: `LlmPerformance`, a server-rendered table. Missing values show as "not recorded", never as zero.
 * Notes: cost is the list-price equivalent from the versioned price table; on the free tier the real bill is zero.
 * Used by: src/app/internal/command-center/page.tsx.
 */
import type { LlmPerformanceRow } from '@/services/internal/llm-performance';

import { SectionHint } from './section-hint';

const MISSING = 'not recorded';

function ms(value: number | null): string {
  return value === null ? MISSING : `${Math.round(value)} ms`;
}

function micros(value: number | null): string {
  return value === null ? 'not priced' : `$${(value / 1_000_000).toFixed(6)}`;
}

export function LlmPerformance({
  rows,
  events,
  days,
}: {
  readonly rows: readonly LlmPerformanceRow[];
  readonly events: number;
  readonly days: number;
}) {
  return (
    <section className="border-outline-variant bg-background mt-8 border" id="llm-performance">
      <div className="border-outline-variant border-b p-5">
        <SectionHint label="Model call latency and cost">
          Taken from recorded model calls, never estimated. Cost is the list-price equivalent from
          the versioned price table; on the free tier the real bill is zero. First-token time is
          recorded for streamed calls only. A model missing from the price table shows as not
          priced.
        </SectionHint>
        <p className="text-muted-foreground mt-2 font-mono text-xs">
          {events} call(s) in the last {days} days
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted-foreground p-5 font-mono text-sm">
          No calls recorded in this window.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left font-mono text-xs">
            <thead className="text-muted-foreground border-outline-variant border-b">
              <tr>
                <th className="p-3">Feature</th>
                <th className="p-3">Calls</th>
                <th className="p-3">Latency p50 / p95</th>
                <th className="p-3">First token p50 / p95</th>
                <th className="p-3">Tokens in / out (mean)</th>
                <th className="p-3">Cost per call (mean)</th>
                <th className="p-3">Priced</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.area}|${r.feature}`} className="border-outline-variant border-b">
                  <td className="p-3">
                    {r.area} / {r.feature}
                  </td>
                  <td className="p-3">{r.calls}</td>
                  <td className="p-3">
                    {ms(r.latencyP50Ms)} / {ms(r.latencyP95Ms)}
                  </td>
                  <td className="p-3">
                    {r.ttftSamples === 0
                      ? MISSING
                      : `${ms(r.ttftP50Ms)} / ${ms(r.ttftP95Ms)} (n=${r.ttftSamples})`}
                  </td>
                  <td className="p-3">
                    {r.meanInputTokens} / {r.meanOutputTokens}
                  </td>
                  <td className="p-3">{micros(r.meanCostMicros)}</td>
                  <td className="p-3">
                    {r.pricedCalls}/{r.calls}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
