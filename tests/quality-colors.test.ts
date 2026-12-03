import { expect, it } from 'vitest';
import { qualityLabelColor, qualityLabelColors } from '../src/quality/colors';
import { DEFAULT_QUALITY_CATEGORIES } from '../src/quality/store';

const hueOf = (color: string) => Number(/^hsl\((\d+) /.exec(color)![1]);
const gap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

it('gives each default label its own color', () => {
  const colorOf = qualityLabelColors(DEFAULT_QUALITY_CATEGORIES);
  expect(new Set(DEFAULT_QUALITY_CATEGORIES.map(colorOf)).size).toBe(
    DEFAULT_QUALITY_CATEGORIES.length,
  );
});

it('is stable, case-insensitive, and independent of label order', () => {
  expect(qualityLabelColor('Good')).toBe(qualityLabelColor(' good '));
  expect(qualityLabelColor('Blurry')).toBe(qualityLabelColor('Blurry'));
  const names = ['Blurry', 'Saturated', 'Edge', 'Empty well', 'Artifact'];
  const forward = qualityLabelColors(names),
    reversed = qualityLabelColors([...names].reverse());
  for (const name of names) expect(forward(name)).toBe(reversed(name));
});

it('keeps many custom labels visibly distinct from each other and from the defaults', () => {
  const names = [
    ...DEFAULT_QUALITY_CATEGORIES,
    'Blurry',
    'Saturated',
    'Edge',
    'Empty well',
    'Artifact',
    'Dim',
    'Clumped',
  ];
  const colorOf = qualityLabelColors(names);
  expect(new Set(names.map(colorOf)).size).toBe(names.length);
  const custom = names.slice(DEFAULT_QUALITY_CATEGORIES.length).map((n) => hueOf(colorOf(n)));
  const known = [147, 258, 351];
  for (const [i, hue] of custom.entries()) {
    for (const other of [...known, ...custom.slice(i + 1)])
      expect(gap(hue, other)).toBeGreaterThanOrEqual(24);
    // never in the yellow range reserved for the selection outline
    expect(hue < 35 || hue > 70).toBe(true);
  }
});

it('still colors a label that is outside the registered set, without throwing', () => {
  const colorOf = qualityLabelColors(['Blurry']);
  expect(colorOf('Something new')).toMatch(/^hsl\(\d+ 62% 62%\)$/);
  expect(colorOf('Something new')).toBe(qualityLabelColor('Something new'));
});
