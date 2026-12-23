import type { MetadataRoute } from 'next';

/**
 * PWA / installable metadata. The service worker (`public/sw.js`) only shows an offline page; see ADR 0010.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'RECSY — honest smartphone recommendations',
    short_name: 'RECSY',
    description:
      'Ask what matters. Get the phone that actually fits you — grounded in real reviews, with receipts.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#fafaf8',
    theme_color: '#111114',
    lang: 'en',
    id: '/',
    icons: [
      { src: '/icon', type: 'image/png', sizes: '32x32' },
      { src: '/apple-icon', type: 'image/png', sizes: '180x180' },
    ],
  };
}
