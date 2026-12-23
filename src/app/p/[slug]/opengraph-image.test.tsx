/**
 * Tests for the phone share card and the page title.
 *
 * Contents: an active phone renders and titles the page; unknown or archived phones do neither.
 *
 * Notes: the image renderer and the phone lookup are mocked.
 *
 * Used by: `pnpm test`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPhonePageData } from '@/services/cache/public-data';

import PhoneOpengraphImage from './opengraph-image';
import { generateMetadata } from './page';

vi.mock('next/og', () => ({
  ImageResponse: class {
    constructor(readonly element: unknown) {}
  },
}));
vi.mock('@/services/cache/public-data', () => ({ getPhonePageData: vi.fn() }));
vi.mock('@/components/phone/PhoneHeader', () => ({ PhoneHeader: () => null }));
vi.mock('@/components/phone/PhoneSpecSummary', () => ({ PhoneSpecSummary: () => null }));
vi.mock('@/components/phone/ScorecardSection', () => ({ ScorecardSection: () => null }));
vi.mock('./phone-alert-button', () => ({ PhoneAlertButton: () => null }));
vi.mock('./phone-chat', () => ({ PhoneChat: () => null }));

const params = Promise.resolve({ slug: 'acme-one' });
const phone = (status: string) =>
  ({ brand: 'Acme', model: 'One', status }) as Awaited<ReturnType<typeof getPhonePageData>>;

describe('phone share card', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('draws the phone name and uses it as the title', async () => {
    vi.mocked(getPhonePageData).mockResolvedValue(phone('active'));
    const image = (await PhoneOpengraphImage({ params })) as unknown as { element: unknown };
    expect(JSON.stringify(image.element)).toContain('One');
    await expect(generateMetadata({ params })).resolves.toMatchObject({
      title: 'Acme One',
      openGraph: { title: 'Acme One · RECSY' },
      twitter: { title: 'Acme One · RECSY' },
    });
  });

  it.each([null, phone('archived')])(
    'has no card for a phone that is not listed',
    async (found) => {
      vi.mocked(getPhonePageData).mockResolvedValue(found);
      await expect(PhoneOpengraphImage({ params })).rejects.toThrow();
      await expect(generateMetadata({ params })).resolves.toEqual({});
    },
  );
});
