import { describe, expect, it } from 'vitest';
import { cumulativeDistances, type Coord } from '../src/geo';
import { appendPath, splitTrail } from '../src/navigation';

// No equador, 0,001° de longitude dá uns 111 m.
const first: Coord[] = [
  [0, 0],
  [0.001, 0],
  [0.002, 0],
  [0.003, 0],
];
const firstCum = cumulativeDistances(first);
const step = firstCum[1]!;

describe('splitTrail', () => {
  it('divide a rota no avanço: o percorrido termina onde a restante começa', () => {
    const { traveled, remaining } = splitTrail([], first, firstCum, step * 1.5);
    expect(traveled).toEqual([[0, 0], [0.001, 0], [0.0015, 0]]);
    expect(remaining).toEqual([[0.0015, 0], [0.002, 0], [0.003, 0]]);
  });

  it('no início, o percorrido é só o ponto de partida e a restante é a rota inteira', () => {
    const { traveled, remaining } = splitTrail([], first, firstCum, 0);
    expect(traveled).toEqual([[0, 0]]);
    expect(remaining).toEqual(first);
  });

  it('depois do recálculo, junta o percorrido na rota anterior e o desvio ao começo da rota nova', () => {
    // Saiu da rota em 0,0015 e desviou para o norte; a rota nova começa no fix que disparou o recálculo.
    const before = appendPath(splitTrail([], first, firstCum, step * 1.5).traveled, [[0.0015, 0.0005], [0.0015, 0.001]]);
    const second: Coord[] = [
      [0.0015, 0.001],
      [0.0025, 0.001],
      [0.0035, 0.001],
    ];
    const secondCum = cumulativeDistances(second);

    const atStart = splitTrail(before, second, secondCum, 0);
    expect(atStart.traveled).toEqual(before);
    expect(atStart.remaining).toEqual(second);

    const { traveled, remaining } = splitTrail(before, second, secondCum, secondCum[1]!);
    expect(traveled).toEqual([[0, 0], [0.001, 0], [0.0015, 0], [0.0015, 0.0005], [0.0015, 0.001], [0.0025, 0.001]]);
    expect(remaining).toEqual([[0.0025, 0.001], [0.0035, 0.001]]);
  });

  it('com vários recálculos, o percorrido continua desde a partida da viagem', () => {
    const second: Coord[] = [
      [0.001, 0.001],
      [0.002, 0.001],
    ];
    const third: Coord[] = [
      [0.002, 0.002],
      [0.003, 0.002],
    ];
    const afterFirst = splitTrail([], first, firstCum, step).traveled;
    const afterSecond = splitTrail(appendPath(afterFirst, [second[0]!]), second, cumulativeDistances(second), Infinity).traveled;
    const { traveled } = splitTrail(appendPath(afterSecond, [third[0]!]), third, cumulativeDistances(third), 0);
    expect(traveled).toEqual([[0, 0], [0.001, 0], [0.001, 0.001], [0.002, 0.001], [0.002, 0.002]]);
  });
});
