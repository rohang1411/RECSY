/**
 * Share card for one phone page.
 *
 * Contents: the image route, its size and alt text.
 *
 * Notes: shows the name only. Scores and prices change and social sites keep old cards, so neither is drawn.
 *
 * Used by: Next.js, for `/p/[slug]` link previews.
 */
import { notFound } from 'next/navigation';
import { ImageResponse } from 'next/og';

import { env } from '@/env';
import { getPhonePageData } from '@/services/cache/public-data';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'Phone on RECSY';

export default async function PhoneOpengraphImage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const phone = await getPhonePageData(slug);
  if (!phone || phone.status !== 'active') notFound();
  const site = new URL(env.NEXT_PUBLIC_SITE_URL).host;

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 64,
        background: 'linear-gradient(150deg, #0d0d10 0%, #1f2937 45%, #0b1220 100%)',
        color: '#f5f5f2',
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
      }}
    >
      <div style={{ display: 'flex', fontSize: 36, fontWeight: 800 }}>RECSY</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', fontSize: 40, color: '#c8cad1' }}>{phone.brand}</div>
        <div style={{ display: 'flex', fontSize: 84, fontWeight: 800, lineHeight: 1.05 }}>
          {phone.model}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 24,
          color: '#9ca3af',
        }}
      >
        <span>Specs, scores from real reviews, and answers with sources.</span>
        <span>{site}</span>
      </div>
    </div>,
    { ...size },
  );
}
