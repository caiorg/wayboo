import type { SlowSpot } from '@wayboo/core';
import { describe, expect, it, vi } from 'vitest';
import { buildSources, freshSlowSpots, layerSpecs, LIVE_TRAFFIC_COLOR, REVEAL_MARGIN, revealCenter, revealTarget, SOURCE, type MapData } from '../src/components/map/mapData';

// O tema real puxa react-native e o store; o mapa só precisa das cores e ícones dos alertas.
vi.mock('@/lib/theme', () => ({ ALERT_COLORS: {}, ALERT_ICONS: {} }));

const base: MapData = { routes: [], alerts: [], slowSpots: [], destination: null, stops: [], puck: null };
const typical: SlowSpot = { lat: -23.56, lon: -46.64, factor: 1.8, observations: 6, when: 'Dia útil, 18:00', live: false };
const now: SlowSpot = {
  lat: -23.57,
  lon: -46.63,
  factor: 2.1,
  observations: 3,
  when: 'Agora',
  live: true,
  path: [
    [-46.631, -23.569],
    [-46.63, -23.57],
    [-46.629, -23.571],
  ],
};
const theme = { dark: false, primary: '#1F5BFF', routeAlt: '#94A3B8', learn: '#7A4DFF' } as Parameters<typeof layerSpecs>[0];

describe('trânsito ao vivo no mapa', () => {
  it('com o ao vivo publicado, desenha o trecho lento sobre a rota e marca o ponto como de agora', () => {
    const s = buildSources({ ...base, slowSpots: [typical, now] });
    expect(s.traffic.features).toHaveLength(1);
    expect(s.traffic.features[0]!.geometry).toEqual({ type: 'LineString', coordinates: now.path });
    expect(s.spots.features.map((f) => f.properties?.live)).toEqual([0, 1]);
  });

  it('sem publicação, não desenha trecho de agora', () => {
    const s = buildSources({ ...base, slowSpots: [typical] });
    expect(s.traffic.features).toEqual([]);
    expect(s.spots.features.map((f) => f.properties?.live)).toEqual([0]);
    expect(buildSources(base).spots.features).toEqual([]);
  });

  it('passada a janela do ao vivo, o plano salvo deixa de mostrar a lentidão de agora', () => {
    const at = Date.UTC(2026, 11, 1, 15, 0);
    expect(freshSlowSpots([typical, now], at, at + 15 * 60_000)).toEqual([typical, now]);
    expect(freshSlowSpots([typical, now], at, at + 16 * 60_000)).toEqual([typical]);
  });

  it('a linha de agora fica por cima da rota, nas duas plataformas', () => {
    const layers = layerSpecs(theme);
    const ids = layers.map((l) => l.id);
    expect(ids.indexOf('traffic-live')).toBeGreaterThan(ids.indexOf('routes-line'));
    expect(layers.find((l) => l.id === 'traffic-live')).toMatchObject({ source: SOURCE.traffic, paint: { 'line-color': LIVE_TRAFFIC_COLOR } });
    const sources = Object.keys(SOURCE);
    expect(sources.indexOf('traffic')).toBe(sources.indexOf('routes') + 1);
  });

  it('o ponto lento fica sob a rota, na mesma ordem na web e no nativo', () => {
    const layers = layerSpecs(theme);
    const web = layers.map((l) => l.id);
    // O nativo desenha fonte por fonte, na ordem de SOURCE.
    const native = Object.values(SOURCE).flatMap((src) => layers.filter((l) => l.source === src).map((l) => l.id));
    expect(native).toEqual(web);
    expect(web.indexOf('spots-heat')).toBeLessThan(web.indexOf('routes-casing'));
  });
});

describe('trajeto percorrido no mapa', () => {
  const traveled: [number, number][] = [
    [-46.6, -23.5],
    [-46.59, -23.5],
  ];

  it('vira uma linha só na navegação, e nada com menos de dois pontos', () => {
    expect(buildSources({ ...base, traveled }).traveled.features).toEqual([
      { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: traveled } },
    ]);
    expect(buildSources({ ...base, traveled: [traveled[0]!] }).traveled.features).toEqual([]);
    expect(buildSources(base).traveled.features).toEqual([]);
  });

  it('fica sob a rota restante, com cor diferente dela nos dois temas', () => {
    for (const t of [theme, { ...theme, dark: true, primary: '#4C82FF', routeAlt: '#64748B' }]) {
      const ids = layerSpecs(t).map((l) => l.id);
      expect(ids.indexOf('traveled-line')).toBeLessThan(ids.indexOf('routes-casing'));
      const color = layerSpecs(t).find((l) => l.id === 'traveled-line')?.paint?.['line-color'];
      expect(color).toBe(t.routeAlt);
      expect(color).not.toBe(t.primary);
    }
  });
});

describe('revealTarget', () => {
  // Pixel 5: 393 x 851 pt, folha cobrindo os 400 pt de baixo e o topo até 100 pt. Meio da área livre: (196,5; 275,5).
  const size = { width: 393, height: 851 };
  const inset = { top: 100, bottom: 400, left: 0, right: 0 };

  it('não move quando o marcador já aparece acima da folha', () => {
    expect(revealTarget({ x: 200, y: 300 }, size, inset, false)).toBeNull();
  });

  it('marcador sob a folha vai para o meio da área livre', () => {
    expect(revealTarget({ x: 100, y: 700 }, size, inset, false)).toEqual({ x: 196.5, y: 275.5 });
  });

  it('marcador encostado na folha, dentro da folga, também move', () => {
    expect(revealTarget({ x: 200, y: 851 - 400 - REVEAL_MARGIN + 1 }, size, inset, false)).not.toBeNull();
  });

  it('marcador sob o topo ou fora da tela move', () => {
    expect(revealTarget({ x: 200, y: 50 }, size, inset, false)).not.toBeNull();
    expect(revealTarget({ x: -20, y: 300 }, size, inset, false)).not.toBeNull();
  });

  it('com always, centraliza mesmo visível', () => {
    expect(revealTarget({ x: 196.5, y: 300 }, size, inset, true)).toEqual({ x: 196.5, y: 275.5 });
  });

  it('painel lateral desloca o meio para a direita', () => {
    const side = { top: 10, bottom: 0, left: 452, right: 72 };
    expect(revealTarget({ x: 200, y: 400 }, { width: 1280, height: 800 }, side, false)).toEqual({ x: 830, y: 405 });
  });
});

describe('revealCenter', () => {
  // Câmera de brinquedo com perspectiva: a escala vertical muda com a distância, como no mapa inclinado da navegação.
  // Depende só do chão relativo ao centro, como a projeção real com zoom, inclinação e rumo fixos.
  const SCALE = 512 * 2 ** 16; // px por unidade de Mercator (zoom 16,5 arredondado)
  const W = 393;
  const H = 727;
  const merc = ([lon, lat]: [number, number]): [number, number] => [(lon / 360) * SCALE, (-Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * SCALE];
  const fromMerc = (x: number, y: number): [number, number] => [(x / SCALE) * 360, (Math.atan(Math.exp((-y / SCALE) * 2 * Math.PI)) * 360) / Math.PI - 90];
  const tilt = 0.0015;
  const project = (p: [number, number], c: [number, number]) => {
    const [px, py] = merc(p);
    const [cx, cy] = merc(c);
    const dy = py - cy;
    const k = 1 / (1 - dy * tilt); // mais perto da câmera (embaixo) fica maior
    return { x: W / 2 + (px - cx) * k, y: H / 2 + dy * k };
  };
  const unproject = (s: { x: number; y: number }, c: [number, number]): [number, number] => {
    const [cx, cy] = merc(c);
    const sy = s.y - H / 2;
    const dy = sy / (1 + sy * tilt);
    const k = 1 / (1 - dy * tilt);
    return fromMerc(cx + (s.x - W / 2) / k, cy + dy);
  };

  it('com perspectiva, o marcador cai exatamente no alvo', () => {
    const center: [number, number] = [-46.63, -23.55];
    const marker = unproject({ x: 120, y: 650 }, center);
    const target = { x: 196.5, y: 230 };
    const next = revealCenter(center, marker, unproject(target, center));
    const landed = project(marker, next);
    expect(landed.x).toBeCloseTo(target.x, 3);
    expect(landed.y).toBeCloseTo(target.y, 3);
    // Subtrair pixels da tela, como na primeira versão, erra o alvo com perspectiva.
    const naive = unproject({ x: W / 2 + 120 - target.x, y: H / 2 + 650 - target.y }, center);
    expect(Math.abs(project(marker, naive).y - target.y)).toBeGreaterThan(20);
  });
});
