import type { SlowSpot } from '@wayboo/core';
import { describe, expect, it, vi } from 'vitest';
import { buildSources, freshSlowSpots, layerSpecs, LIVE_TRAFFIC_COLOR, SOURCE, type MapData } from '../src/components/map/mapData';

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
