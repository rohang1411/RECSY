/**
 * <!-- not-a-metric:file -->
 * /internal/eval/review: the human review queue for live traffic (Plan 35 WP-16).
 *
 * Contents: the page.
 * Notes: behind the internal dashboard login; the data call also needs the eval access token.
 * Used by: the internal dashboard.
 */
import type { Metadata } from 'next';

import { ReviewClient } from './review-client';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Review queue | RECSY' };

export default function ReviewQueuePage() {
  return <ReviewClient />;
}
