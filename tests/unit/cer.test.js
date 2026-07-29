/**
 * Unit tests — Character Error Rate (CER) utility.
 */
const { levenshteinDistance, characterErrorRate, aggregateCER } = require('../../utils/cer');

describe('levenshteinDistance', () => {
  it('returns 0 for identical strings', () => {
    expect(levenshteinDistance('MBIENYI', 'MBIENYI')).toBe(0);
  });

  it('returns the length of the other string when one is empty', () => {
    expect(levenshteinDistance('', 'ABC')).toBe(3);
    expect(levenshteinDistance('ABC', '')).toBe(3);
  });

  it('counts a single substitution as distance 1', () => {
    expect(levenshteinDistance('BUEA', 'BUEB')).toBe(1);
  });

  it('handles insertions and deletions', () => {
    expect(levenshteinDistance('CAT', 'CATS')).toBe(1);
    expect(levenshteinDistance('CATS', 'CAT')).toBe(1);
  });
});

describe('characterErrorRate', () => {
  it('returns 0 for an exact match', () => {
    expect(characterErrorRate('FAKO', 'FAKO')).toBe(0);
  });

  it('returns null when both hypothesis and reference are empty', () => {
    expect(characterErrorRate('', '')).toBeNull();
  });

  it('returns 1 when reference has text but hypothesis is empty', () => {
    expect(characterErrorRate('', 'FAKO')).toBe(1);
  });

  it('computes a proportional error rate for partial mismatches', () => {
    // 'MBIENYI DANIEL' (14 chars) vs 'MBIENYI DANIEI' (14 chars) — 1 substitution
    const cer = characterErrorRate('MBIENYI DANIEI', 'MBIENYI DANIEL');
    expect(cer).toBeCloseTo(1 / 14, 5);
  });

  it('clamps at 1 when the hypothesis is wildly different / longer than the reference', () => {
    const cer = characterErrorRate('COMPLETELY UNRELATED TEXT HERE', 'AB');
    expect(cer).toBe(1);
  });

  it('trims whitespace before comparing', () => {
    expect(characterErrorRate('  BUEA  ', 'BUEA')).toBe(0);
  });
});

describe('aggregateCER', () => {
  it('returns null when there are no fields with reference text', () => {
    expect(aggregateCER([{ hypothesis: 'x', reference: '' }])).toBeNull();
    expect(aggregateCER([])).toBeNull();
  });

  it('weights fields by reference length rather than averaging per-field CER', () => {
    // Field A: 1 error in a 4-char reference. Field B: exact match on 40-char reference.
    const pairs = [
      { hypothesis: 'FAKB', reference: 'FAKO' }, // distance 1, len 4
      { hypothesis: 'A'.repeat(40), reference: 'A'.repeat(40) }, // distance 0, len 40
    ];
    // Corpus-level: 1 error / 44 total reference chars, NOT (1/4 + 0/40) / 2
    expect(aggregateCER(pairs)).toBeCloseTo(1 / 44, 5);
  });

  it('returns 0 when every field matches exactly', () => {
    const pairs = [
      { hypothesis: 'BUEA', reference: 'BUEA' },
      { hypothesis: 'FAKO', reference: 'FAKO' },
    ];
    expect(aggregateCER(pairs)).toBe(0);
  });
});
