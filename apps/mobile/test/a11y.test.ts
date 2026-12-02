import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ AccessibilityInfo: {} }));

const { fitWithPinned } = await import('../src/lib/a11y');

describe('fitWithPinned', () => {
  const items = ['a', 'b', 'c', 'd'];

  it('sem leitor de tela, corta do fim, levando o fixo primeiro', () => {
    expect(fitWithPinned(items, 'x', 4, false)).toEqual(['a', 'b', 'c', 'd']);
    expect(fitWithPinned(items, 'x', 5, false)).toEqual(['a', 'b', 'c', 'd', 'x']);
  });

  it('com leitor de tela, o fixo toma o lugar do último que caberia', () => {
    expect(fitWithPinned(items, 'x', 4, true)).toEqual(['a', 'b', 'c', 'x']);
    expect(fitWithPinned(items, 'x', 1, true)).toEqual(['x']);
  });

  it('com espaço para todos, a ordem não muda', () => {
    expect(fitWithPinned(items, 'x', Infinity, true)).toEqual(['a', 'b', 'c', 'd', 'x']);
  });

  it('sem espaço ou sem fixo, só corta', () => {
    expect(fitWithPinned(items, 'x', 0, true)).toEqual([]);
    expect(fitWithPinned(items, null, 2, true)).toEqual(['a', 'b']);
  });
});
