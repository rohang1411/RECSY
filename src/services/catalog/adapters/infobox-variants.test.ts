/**
 * Tests for narrowing a series infobox to one model.
 *
 * Purpose: values labelled for a sibling model must never reach the parser, and a field with no label for this
 * model must be dropped rather than borrowed.
 */
import { describe, expect, it } from 'vitest';

import { scopeInfoboxToModel } from './infobox-variants';

const SERIES = [
  '{{Infobox mobile phone',
  "| weight = '''S23:''' {{convert|168|g|oz|abbr=on}}<br>'''S23+:''' {{convert|195|g|oz|abbr=on}}<br>'''S23 Ultra:''' {{convert|233|g|oz|abbr=on}}",
  "| battery = '''S23 and S23 FE:''' 4500 mAh<br>'''S23 Ultra:''' 5000 mAh",
  "| camera = '''Ultra:''' 200 MP periscope",
  '| os = Original: Android 13<br>Current: Android 16',
  '| sound = Stereo speakers',
  '}}',
].join('\n');

describe('scopeInfoboxToModel', () => {
  it('keeps only the lines for the asked model', () => {
    const scoped = scopeInfoboxToModel(SERIES, 'Galaxy S23');
    expect(scoped).toContain('168 g');
    expect(scoped).not.toContain('195 g');
    expect(scoped).not.toContain('233 g');
    expect(scoped).toContain('4500 mAh');
    expect(scoped).not.toContain('5000 mAh');
  });

  it('matches a label that names two models', () => {
    expect(scopeInfoboxToModel(SERIES, 'Galaxy S23 FE')).toContain('4500 mAh');
  });

  it('drops a field labelled only for other models', () => {
    const scoped = scopeInfoboxToModel(SERIES, 'Galaxy S23');
    expect(scoped).not.toContain('200 MP');
  });

  it('keeps unlabelled fields and version history', () => {
    const scoped = scopeInfoboxToModel(SERIES, 'Galaxy S23+');
    expect(scoped).toContain('Android 13');
    expect(scoped).toContain('Stereo speakers');
    expect(scoped).toContain('195 g');
  });

  it('does not let "Pro" stand for "Pro Max"', () => {
    const box = [
      '{{Infobox mobile phone',
      '| battery = {{ubl|Pro: 3988 mAh|Pro Max: 5088 mAh}}',
      '| storage = {{ubl|256 GB|2 TB (Pro Max only)}}',
      '}}',
    ].join('\n');
    expect(scopeInfoboxToModel(box, 'iPhone 17 Pro Max')).toContain('5088');
    expect(scopeInfoboxToModel(box, 'iPhone 17 Pro Max')).not.toContain('3988');
    expect(scopeInfoboxToModel(box, 'iPhone 17 Pro Max')).toContain('2 TB');
    expect(scopeInfoboxToModel(box, 'iPhone 17 Pro')).toContain('3988');
    expect(scopeInfoboxToModel(box, 'iPhone 17 Pro')).not.toContain('2 TB');
  });
});

describe('number labels and templates', () => {
  const box = [
    '{{Infobox mobile phone',
    "| battery = {{ubl\n|'''15:''' {{nowrap|3349 mAh}}\n|'''15 Plus:''' {{nowrap|4383 mAh}}\n}}",
    "| storage = '''Phone (2a):''' 128, 256{{Nbsp}}GB<br>'''Phone (2a) Plus:''' 256{{Nbsp}}GB",
    '| display = {{ Ubl| {{ convert|157|mm|in|1|order=flip}} }}',
    '}}',
  ].join('\n');

  it('reads a bare model number as a label', () => {
    expect(scopeInfoboxToModel(box, '15 Plus')).not.toContain('3349');
    expect(scopeInfoboxToModel(box, '15')).not.toContain('4383');
  });

  it('keeps the brackets that are part of a model name', () => {
    expect(scopeInfoboxToModel(box, 'Phone (2a)')).toContain('128, 256 GB');
    expect(scopeInfoboxToModel(box, 'Phone (2a) Plus')).not.toContain('128, 256');
  });

  it('keeps numbers written as templates', () => {
    expect(scopeInfoboxToModel(box, '15')).toContain('6.2 in');
  });
});
