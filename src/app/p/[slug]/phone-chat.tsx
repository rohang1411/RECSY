'use client';

import { ArrowRight } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { QuotaMeter } from '@/components/quota/QuotaMeter';
import { QuotaSheet } from '@/components/quota/QuotaSheet';
import { quotaStore } from '@/components/quota/quota-store';
import {
  handleMeteredError,
  createMeteredRequestInit,
  type MeteredErrorResponse,
} from '@/lib/metered-fetch';
import { savePendingIntent } from '@/lib/pending-intent';
import { toast } from 'sonner';

import { CitationChip } from '@/components/phone/CitationChip';
import { ProvenanceInspectorSheet } from '@/components/trace/ProvenanceInspectorSheet';
import type { AskRetrievalTrace } from '@/lib/ask-retrieval-trace';
import {
  CLIENT_SETTING_DEFAULTS,
  CLIENT_SETTING_KEYS,
  useClientSetting,
} from '@/lib/client-settings';
import { readNdjson } from '@/lib/ndjson';
import { markUnverified } from '@/lib/unverified';
import { AnswerFeedback } from '@/components/feedback/AnswerFeedback';
import type { ResolvedCitation } from '@/services/chat/citations';
import type { SourceDisagreement } from '@/services/chat/source-disagreements';
import type { QuotaSnapshotLite } from '@/services/metering/types';

const CITATION_TAG =
  /\[c:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]/gi;

type StreamEvent =
  | { type: 'status'; stage: 'retrieving' | 'generating' }
  | { type: 'meta'; phoneId: string; retrievedChunkIds: string[] }
  | { type: 'citation'; citation: ResolvedCitation }
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      queryId?: string;
      citations: ResolvedCitation[];
      usage: { tokensIn: number; tokensOut: number };
      model: string;
      retrievalMs: number;
      retrievalTrace?: AskRetrievalTrace;
      quota?: QuotaSnapshotLite;
      streamed?: boolean;
      citationRepairs?: number;
      unverifiedSentences?: string[];
      sourceDisagreements?: SourceDisagreement[];
    }
  | { type: 'error'; code: string; message: string; quota?: QuotaSnapshotLite }
  | { type: 'quota'; quota: QuotaSnapshotLite };

function AnswerBody({
  text,
  citations,
  unverified = [],
}: {
  text: string;
  citations: ResolvedCitation[];
  unverified?: readonly string[];
}) {
  const { byId, order } = useMemo(() => {
    const byId = new Map<string, ResolvedCitation>();
    const order = new Map<string, number>();
    let n = 1;
    for (const c of citations) {
      const id = c.chunkId.toLowerCase();
      byId.set(id, c);
      if (!order.has(id)) order.set(id, n++);
    }
    return { byId, order };
  }, [citations]);

  const parts: ReactNode[] = [];
  let k = 0;
  for (const segment of markUnverified(text, unverified)) {
    const inner: ReactNode[] = [];
    let last = 0;
    const re = new RegExp(CITATION_TAG.source, CITATION_TAG.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(segment.text)) !== null) {
      if (m.index > last) {
        inner.push(<span key={`t-${k++}`}>{segment.text.slice(last, m.index)}</span>);
      }
      const id = m[1]!.toLowerCase();
      const cit = byId.get(id);
      const label = String(order.get(id) ?? '?');
      inner.push(<CitationChip key={`c-${k++}`} citation={cit} label={label} />);
      last = m.index + m[0].length;
    }
    if (last < segment.text.length) {
      inner.push(<span key={`t-${k++}`}>{segment.text.slice(last)}</span>);
    }
    if (segment.unverified) {
      parts.push(
        <span
          key={`u-${k++}`}
          data-testid="unverified-sentence"
          className="underline decoration-amber-500 decoration-dotted underline-offset-4"
          title="We couldn't verify this against the cited source"
        >
          {inner}
          <span className="text-secondary ml-1 text-xs">
            (couldn&apos;t verify this against the cited source)
          </span>
        </span>,
      );
    } else {
      parts.push(...inner);
    }
  }
  return <div className="text-primary text-base leading-7 whitespace-pre-wrap">{parts}</div>;
}

function SourcesDisagree({ disagreements }: { disagreements: readonly SourceDisagreement[] }) {
  if (disagreements.length === 0) return null;
  return (
    <aside data-testid="sources-disagree" className="mt-5 border-l-2 border-amber-500 pl-4">
      <p className="meta-label text-primary">Sources disagree</p>
      <ul className="text-secondary mt-2 space-y-1 text-sm">
        {disagreements.map((d) => (
          <li key={d.label}>
            {d.label}:{' '}
            {d.values.map((v, i) => (
              <span key={v.value}>
                {i > 0 ? ', ' : null}
                {v.value} (
                <a href={v.sourceUrl} target="_blank" rel="noreferrer" className="underline">
                  {v.sourceTitle}
                </a>
                )
              </span>
            ))}
          </li>
        ))}
      </ul>
    </aside>
  );
}

export function PhoneChat({ phoneSlug }: { phoneSlug: string }) {
  const [query, setQuery] = useState('');
  const [answer, setAnswer] = useState('');
  const [citations, setCitations] = useState<ResolvedCitation[]>([]);
  const [unverified, setUnverified] = useState<string[]>([]);
  const [disagreements, setDisagreements] = useState<SourceDisagreement[]>([]);
  const [queryId, setQueryId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusStage, setStatusStage] = useState<'retrieving' | 'generating' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{
    retrievalMs?: number;
    model?: string;
    retrievalTrace?: AskRetrievalTrace;
  } | null>(null);
  const [isInspectorOpen, setIsInspectorOpen] = useState(false);
  const [enterToSend] = useClientSetting<boolean>(
    CLIENT_SETTING_KEYS.enterToSend,
    CLIENT_SETTING_DEFAULTS[CLIENT_SETTING_KEYS.enterToSend],
  );
  const pendingQueryRef = useRef<string>('');
  const [isQuotaSheetOpen, setIsQuotaSheetOpen] = useState(false);
  const [quotaReason, setQuotaReason] = useState<'free_exhausted' | 'sub_exhausted' | 'device_cap'>(
    'free_exhausted',
  );

  const ask = useCallback(async () => {
    const q = query.trim();
    if (!q || busy) return;
    pendingQueryRef.current = q;
    setBusy(true);
    setStatusStage(null);
    setError(null);
    setAnswer('');
    setCitations([]);
    setUnverified([]);
    setDisagreements([]);
    setQueryId(null);
    setMeta(null);
    quotaStore.setPipFlash('pulse');

    try {
      const res = await fetch(
        '/api/ask',
        createMeteredRequestInit({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phoneSlug, query: q }),
        }),
      );

      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as MeteredErrorResponse | null;
        const action = handleMeteredError(res.status, j, res.headers.get('Retry-After'));
        quotaStore.setPipFlash('restored');
        setQuery(pendingQueryRef.current);

        if (action.kind === 'quota') {
          setQuotaReason(action.reason);
          setIsQuotaSheetOpen(true);
        } else if (action.kind === 'auth') {
          savePendingIntent({ text: pendingQueryRef.current, route: `/p/${phoneSlug}` });
          window.location.href = '/login';
        } else if (action.kind === 'toast') {
          toast.error(action.message);
        } else {
          setError(action.message);
        }
        return;
      }

      quotaStore.setPipFlash('spent');
      pendingQueryRef.current = '';

      if (!res.body) throw new Error('No response body');

      let assembled = '';

      for await (const evt of readNdjson<StreamEvent>(res.body)) {
        switch (evt.type) {
          case 'status':
            setStatusStage(evt.stage);
            break;
          case 'citation':
            setCitations((prev) => {
              if (
                prev.some((c) => c.chunkId.toLowerCase() === evt.citation.chunkId.toLowerCase())
              ) {
                return prev;
              }
              return [...prev, evt.citation];
            });
            break;
          case 'delta':
            assembled += evt.text;
            setAnswer(assembled);
            break;
          case 'done':
            setStatusStage(null);
            setCitations(evt.citations);
            setUnverified(evt.unverifiedSentences ?? []);
            setDisagreements(evt.sourceDisagreements ?? []);
            setQueryId(evt.queryId ?? null);
            setMeta({
              retrievalMs: evt.retrievalMs,
              model: evt.model,
              retrievalTrace: evt.retrievalTrace,
            });
            if (evt.quota) {
              quotaStore.updateFromQuotaLite(evt.quota);
            }
            void quotaStore.refresh();
            break;
          case 'quota':
            if (evt.quota) {
              quotaStore.updateFromQuotaLite(evt.quota);
            }
            void quotaStore.refresh();
            break;
          case 'error':
            throw new Error(evt.message);
          default:
            // Unknown event types ignored for forward compatibility
            break;
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
      setStatusStage(null);
      void quotaStore.refresh();
    }
  }, [busy, phoneSlug, query]);

  return (
    <section className="px-grid-margin py-10">
      <div className="border-outline-variant bg-background border">
        <div className="border-outline-variant border-b p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="meta-label">Ask a question</p>
              <h2 className="font-display text-primary mt-3 text-4xl font-extrabold tracking-normal uppercase">
                Ask About This Phone
              </h2>
              <p className="text-muted-foreground mt-3 max-w-3xl text-sm leading-6">
                Excerpts are scoped to this device. For cross-device picks, use the recommender or
                Browse catalog.
              </p>
            </div>
            <div className="shrink-0 sm:self-start">
              <QuotaMeter onOpenOptions={() => setIsQuotaSheetOpen(true)} />
            </div>
          </div>
        </div>

        <div className="bg-outline-variant grid gap-px lg:grid-cols-[1fr_auto]">
          <div className="bg-background p-5">
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor="phone-ask-query" className="meta-label text-[10px]">
                Your question
              </label>
              <QuotaMeter onOpenOptions={() => setIsQuotaSheetOpen(true)} compact />
            </div>
            <textarea
              id="phone-ask-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (enterToSend && e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void ask();
                }
              }}
              rows={3}
              placeholder="How is the battery life for heavy camera use?"
              className="border-outline bg-background placeholder:text-muted-foreground text-primary focus-visible:border-primary w-full resize-y border-b px-0 py-3 font-mono text-base focus-visible:ring-0 focus-visible:outline-none disabled:opacity-50 md:text-sm"
              disabled={busy}
            />
          </div>
          <div className="bg-background flex p-5 lg:items-end">
            <button
              type="button"
              onClick={() => void ask()}
              disabled={busy || !query.trim()}
              className="border-outline text-primary hover:bg-primary hover:text-background focus-visible:bg-primary focus-visible:text-background inline-flex h-12 items-center justify-center border px-6 font-mono text-[11px] tracking-[0.18em] uppercase transition-colors focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
            >
              {busy
                ? statusStage === 'generating'
                  ? 'Writing...'
                  : statusStage === 'retrieving'
                    ? 'Searching...'
                    : 'Thinking...'
                : 'Ask'}
            </button>
          </div>
        </div>

        {busy && !answer ? (
          <div className="border-outline-variant text-muted-foreground flex items-center gap-2 border-t p-5 font-mono text-xs">
            <span className="bg-primary size-2 animate-pulse rounded-none" />
            <span>
              {statusStage === 'generating'
                ? 'Writing answer...'
                : statusStage === 'retrieving'
                  ? 'Searching reviews...'
                  : 'Thinking...'}
            </span>
          </div>
        ) : null}

        {error ? (
          <p
            className="border-outline-variant text-destructive border-t p-5 font-mono text-sm"
            role="alert"
          >
            Error: {error}
          </p>
        ) : null}

        {answer ? (
          <article className="border-outline-variant border-t p-5">
            <p className="meta-label text-primary mb-4">Answer</p>
            <AnswerBody text={answer} citations={citations} unverified={unverified} />
            <SourcesDisagree disagreements={disagreements} />
            {queryId && !busy ? <AnswerFeedback key={queryId} queryId={queryId} /> : null}
            {meta?.retrievalMs != null ? (
              <p className="text-muted-foreground mt-5 font-mono text-xs">
                Retrieved in {Math.round(meta.retrievalMs)} ms
                {meta.model ? ` / ${meta.model}` : ''}
              </p>
            ) : null}
            {meta?.retrievalTrace ? (
              <div className="border-outline-variant mt-5 border-t pt-4">
                <button
                  type="button"
                  onClick={() => setIsInspectorOpen(true)}
                  className="group border-outline-variant bg-surface-container-low hover:border-accent hover:bg-surface-container relative flex w-full items-center justify-between border p-4 text-left transition-all duration-200 hover:shadow-[0_0_24px_rgba(216,107,56,0.12)]"
                >
                  <div className="flex items-center gap-3">
                    <span className="border-accent/40 bg-accent/10 text-accent flex size-7 items-center justify-center border font-mono text-xs font-bold">
                      ⬡
                    </span>
                    <div>
                      <p className="text-primary group-hover:text-accent font-mono text-xs font-bold tracking-[0.16em] uppercase transition-colors">
                        Inspect Visual Retrieval Pipeline & Synthesis
                      </p>
                      <p className="text-muted-foreground mt-0.5 font-mono text-[11px]">
                        Trace how {meta.retrievalTrace.distinctSourceCount} sources &{' '}
                        {meta.retrievalTrace.chunkCount} excerpts were retrieved, filtered, and
                        synthesized.
                      </p>
                    </div>
                  </div>
                  <div className="text-accent flex items-center gap-2 font-mono text-[11px] font-semibold tracking-wider uppercase">
                    <span className="hidden sm:inline">Explore Pipeline</span>
                    <ArrowRight className="size-4 transition-transform group-hover:translate-x-1" />
                  </div>
                </button>
              </div>
            ) : null}
          </article>
        ) : null}
      </div>
      <QuotaSheet
        isOpen={isQuotaSheetOpen}
        onClose={() => setIsQuotaSheetOpen(false)}
        reason={quotaReason}
        onSelectProduct={(code) => {
          window.location.href = `/pricing?product=${code}`;
        }}
      />
      {meta?.retrievalTrace ? (
        <ProvenanceInspectorSheet
          isOpen={isInspectorOpen}
          onClose={() => setIsInspectorOpen(false)}
          trace={meta.retrievalTrace}
          query={query}
          answerText={answer}
          phoneTitle={`Evidence Trace // ${phoneSlug}`}
        />
      ) : null}
    </section>
  );
}
