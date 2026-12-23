// @vitest-environment jsdom
/**
 * Tests for the site header.
 *
 * Contents: the home link and both navigation menus.
 *
 * Notes: the account cluster is mocked out; it has its own behaviour.
 *
 * Used by: `pnpm test`.
 */
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AppHeader } from './AppHeader';

vi.mock('./HeaderRightCluster', () => ({ HeaderRightCluster: () => null }));

describe('AppHeader', () => {
  it('links home and to the same pages in the desktop and mobile menus', () => {
    render(<AppHeader />);
    expect(screen.getByRole('link', { name: 'RECSY home' }).getAttribute('href')).toBe('/');
    const hrefs = (name: string) =>
      within(screen.getByRole('navigation', { name }))
        .getAllByRole('link')
        .map((a) => a.getAttribute('href'));
    expect(hrefs('Primary')).toEqual([
      '/recommend',
      '/browse',
      '/compare',
      '/pricing',
      '/about',
      '/settings',
    ]);
    expect(hrefs('Primary mobile')).toEqual(hrefs('Primary'));
  });
});
