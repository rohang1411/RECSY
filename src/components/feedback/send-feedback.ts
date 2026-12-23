/**
 * Client call for `/api/feedback` (Plan 35 WP-43).
 *
 * Contents: `sendFeedback`, true when the server stored the rating.
 * Used by: `AnswerFeedback.tsx`, `PickFeedback.tsx`.
 */
export async function sendFeedback(body: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}
