/**
 * The judge providers used by the eval scripts.
 *
 * Contents: `JUDGES`, `JudgeName` and `judgeClient`.
 *
 * Notes: Plan 35 WP-10 and WP-12. Both judges are a different model family from the Gemini generator. Pacing sits
 * under the free-tier limits measured with `pnpm eval:quota` (Groq 30 requests and 8,000 tokens per minute; NVIDIA
 * NIM limits were not measured, so its pacing is a conservative guess). A script helper, not `src/`, so it reads
 * `process.env` directly; keys come from `.env.local` and are never logged.
 *
 * Used by: `scripts/eval-gold.ts` and `scripts/eval-answers.ts`.
 */
import {
  createOpenAiCompatClient,
  type JudgeCall,
  type JudgeClient,
} from '@/services/eval/gold/judge';

export const JUDGES = {
  groq: {
    baseUrl: 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
    model: 'openai/gpt-oss-120b',
    rpm: 25,
    tpm: 6500,
    reasoningEffort: 'low' as const,
    maxTokens: 1500,
    timeoutMs: 120_000,
  },
  nim: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKey: 'NVIDIA_NIM_API_KEY',
    model: 'nvidia/nemotron-3-ultra-550b-a55b',
    rpm: 30,
    tpm: 1_000_000,
    reasoningEffort: undefined,
    // It reasons before answering: 1,900 to 4,400 output tokens and up to 116 s per 10 passages in a probe.
    maxTokens: 12_000,
    timeoutMs: 400_000,
  },
};
export type JudgeName = keyof typeof JUDGES;

export function judgeClient(name: JudgeName, onCall?: (call: JudgeCall) => void): JudgeClient {
  const j = JUDGES[name];
  const apiKey = process.env[j.envKey]?.trim();
  if (!apiKey) throw new Error(`${j.envKey} is not set in .env.local`);
  return createOpenAiCompatClient({
    name,
    baseUrl: j.baseUrl,
    apiKey,
    model: j.model,
    reasoningEffort: j.reasoningEffort,
    maxTokens: j.maxTokens,
    timeoutMs: j.timeoutMs,
    onCall,
  });
}
