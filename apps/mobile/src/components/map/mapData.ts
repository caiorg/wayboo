import { LIVE_WINDOW_MS, type Coord, type LatLon, type RoadAlert, type SlowSpot } from '@wayboo/core';
import type { FeatureCollection } from 'geojson';
import { ALERT_SEVERITY, groupAlerts, severityRank } from '@/lib/alertGroups';
import { metersToPixelsAtZoom22 } from '@/lib/gpsAccuracy';
import { ALERT_COLORS, ALERT_ICONS, type Theme } from '@/lib/theme';

export interface MapRoute {
  id: string;
  coords: Coord[];
  selected: boolean;
}

export interface MapData {
  routes: MapRoute[];
  /** Trajeto já percorrido na navegação, desenhado sob a rota restante. Vazio fora da navegação. */
  traveled?: Coord[];
  alerts: RoadAlert[];
  slowSpots: SlowSpot[];
  destination: LatLon | null;
  stops: LatLon[];
  /** `accuracy`: raio de incerteza do GPS em metros, desenhado em volta da bolinha. */
  puck: { lat: number; lon: number; heading: number | null; accuracy?: number | null } | null;
}

/** Distância em pt de cada borda do mapa até a área que nenhum painel cobre. */
export interface ScreenInset {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * `reveal` move o mapa sem mudar zoom, inclinação nem rumo, para `point` cair no meio da área livre de `inset`.
 * Com `always` falso, só move se o ponto estiver fora dessa área.
 */
export type CameraCommand =
  | { type: 'fit'; bounds: [number, number, number, number]; padding: ScreenInset }
  | { type: 'follow'; center: Coord; bearing: number; zoom: number; pitch: number }
  | { type: 'center'; center: Coord; zoom: number }
  | { type: 'reveal'; point: Coord; inset: ScreenInset; always: boolean };

/** Folga em pt em volta do ponto de `reveal`: raio do maior marcador de alerta mais o selo de contagem. */
export const REVEAL_MARGIN = 28;

/**
 * Ponto da tela, em pt, onde `at` deve cair: o meio da área livre de `inset`.
 * `null` quando `at` já está na área livre, com `REVEAL_MARGIN` de folga, e `always` é falso.
 */
export function revealTarget(
  at: { x: number; y: number },
  size: { width: number; height: number },
  inset: ScreenInset,
  always: boolean,
): { x: number; y: number } | null {
  const inside =
    at.x >= inset.left + REVEAL_MARGIN &&
    at.x <= size.width - inset.right - REVEAL_MARGIN &&
    at.y >= inset.top + REVEAL_MARGIN &&
    at.y <= size.height - inset.bottom - REVEAL_MARGIN;
  if (inside && !always) return null;
  return { x: (inset.left + size.width - inset.right) / 2, y: (inset.top + size.height - inset.bottom) / 2 };
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const latOf = (y: number) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90;

/**
 * Novo centro para `point` ficar onde hoje está `ground`, o ponto do chão sob o alvo na tela (`unproject` do alvo).
 * Com zoom, inclinação e rumo fixos, mover o centro desloca todo o chão pelo mesmo vetor em Mercator, então o
 * resultado vale também com o mapa inclinado da navegação. Subtrair pixels da tela não vale: a perspectiva muda a escala.
 */
export function revealCenter(center: Coord, point: Coord, ground: Coord): Coord {
  return [center[0] + point[0] - ground[0], latOf(mercY(center[1]) + mercY(point[1]) - mercY(ground[1]))];
}

export interface MapViewProps {
  theme: Theme;
  data: MapData;
  /** `nonce` muda a cada comando, para repetir o mesmo enquadramento quando preciso. */
  camera: (CameraCommand & { nonce: number }) | null;
  initialCenter: Coord;
  onLongPress?: (p: LatLon) => void;
  onUserPan?: () => void;
  /**
   * Centro do mapa depois que o usuário move a câmera. Enquadramentos feitos pelo app (rota, GPS) não contam.
   * Sem GPS, é a referência de origem e de "Alertas por perto".
   */
  onCenterChange?: (center: Coord) => void;
  /** Toque num marcador de alerta. `id` é o alerta mostrado no marcador; o grupo sai de `groupOf`. */
  onAlertPress?: (id: string) => void;
  /**
   * Espaço em pt que a atribuição deixa livre: acima dos painéis de baixo, à direita do painel lateral e à esquerda
   * da coluna de botões. `right` só vale na web; no nativo a atribuição é um botão "i" no canto esquerdo.
   */
  attributionInset?: { bottom: number; left: number; right: number };
}

/**
 * No nativo, as fontes são desenhadas nesta ordem, e as camadas de cada uma vão juntas. A web segue a ordem de
 * `layerSpecs`, então as duas precisam bater: `spots` fica sob a rota e `traffic` sobre ela.
 */
export const SOURCE = { spots: 'spots', traveled: 'traveled', routes: 'routes', traffic: 'traffic', alerts: 'alerts', points: 'points' } as const;

/** Camadas que respondem ao toque num marcador de alerta. */
export const ALERT_LAYERS = ['alerts-dot', 'alerts-icon', 'alerts-badge', 'alerts-badge-count'];

/** Id do alerta do primeiro marcador tocado, ou `null`. */
export function alertIdOf(features: readonly { properties?: Record<string, unknown> | null }[] | undefined): string | null {
  const id = features?.find((f) => typeof f.properties?.id === 'string')?.properties?.id;
  return typeof id === 'string' ? id : null;
}

/** Cor da lentidão medida agora no mapa. */
export const LIVE_TRAFFIC_COLOR = '#DC2626';

/** Lado, em px lógicos, das imagens de glifo registradas no mapa. As camadas escalam com `icon-size`. */
export const GLYPH_IMAGE_SIZE = 24;

const glyphImage = (glyph: string) => `glyph-${glyph}`;
const alertImage = (type: string) => glyphImage(ALERT_ICONS[type] ?? 'alert');
const countGlyph = (n: number) => (n > 9 ? 'numeric-9-plus' : `numeric-${n}`);

/**
 * Glifos brancos do MaterialCommunityIcons que as camadas usam, por nome de imagem.
 * Cada plataforma rasteriza e registra no MapLibre (`Images` no nativo, `addImage` na web).
 */
export const MAP_GLYPHS: Record<string, string> = Object.fromEntries(
  [...Object.values(ALERT_ICONS), 'alert', ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map(countGlyph)].map((g) => [glyphImage(g), g]),
);

/**
 * Pontos lentos de um plano para o mapa. O plano é uma foto do momento em que foi pedido: passada a janela do
 * ao vivo, a lentidão medida naquele momento já não é "agora" e sai. Os pontos típicos ficam.
 */
export function freshSlowSpots(spots: SlowSpot[], planCreatedAt: number, now: number): SlowSpot[] {
  return now - planCreatedAt <= LIVE_WINDOW_MS ? spots : spots.filter((s) => !s.live);
}

export function buildSources(data: MapData): Record<keyof typeof SOURCE, FeatureCollection> {
  // Alternativas primeiro: a selecionada é desenhada por cima.
  const routes = [...data.routes].sort((a, b) => Number(a.selected) - Number(b.selected));
  const traveled = data.traveled ?? [];
  return {
    traveled: {
      type: 'FeatureCollection',
      features: traveled.length >= 2 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: traveled } }] : [],
    },
    routes: {
      type: 'FeatureCollection',
      features: routes.map((r) => ({
        type: 'Feature',
        properties: { id: r.id, selected: r.selected ? 1 : 0 },
        geometry: { type: 'LineString', coordinates: r.coords },
      })),
    },
    alerts: {
      type: 'FeatureCollection',
      // Alertas no mesmo ponto viram um marcador com o ícone do mais grave e a contagem.
      features: groupAlerts(data.alerts).map((g) => ({
        type: 'Feature',
        properties: {
          id: g.top.id,
          color: ALERT_COLORS[g.top.type] ?? '#DC2626',
          icon: alertImage(g.top.type),
          count: g.alerts.length,
          countIcon: glyphImage(countGlyph(g.alerts.length)),
          // Maior = desenhado por cima.
          sort: ALERT_SEVERITY.length - severityRank(g.top.type),
        },
        geometry: { type: 'Point', coordinates: [g.lon, g.lat] },
      })),
    },
    // Trechos lentos agora (ao vivo publicado), desenhados sobre a rota.
    traffic: {
      type: 'FeatureCollection',
      features: data.slowSpots.flatMap((s) =>
        s.live && s.path && s.path.length >= 2
          ? [{ type: 'Feature' as const, properties: { factor: s.factor }, geometry: { type: 'LineString' as const, coordinates: s.path } }]
          : [],
      ),
    },
    spots: {
      type: 'FeatureCollection',
      features: data.slowSpots.map((s) => ({
        type: 'Feature',
        properties: { factor: s.factor, live: s.live ? 1 : 0 },
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      })),
    },
    points: {
      type: 'FeatureCollection',
      features: [
        ...(data.destination
          ? [{ type: 'Feature' as const, properties: { kind: 'dest' }, geometry: { type: 'Point' as const, coordinates: [data.destination.lon, data.destination.lat] } }]
          : []),
        ...data.stops.map((s) => ({
          type: 'Feature' as const,
          properties: { kind: 'stop' },
          geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
        })),
        ...(data.puck
          ? [
              {
                type: 'Feature' as const,
                properties: {
                  kind: 'puck',
                  ...(data.puck.accuracy != null ? { accuracyPx22: metersToPixelsAtZoom22(data.puck.accuracy, data.puck.lat) } : {}),
                },
                geometry: { type: 'Point' as const, coordinates: [data.puck.lon, data.puck.lat] },
              },
            ]
          : []),
      ],
    },
  };
}

/** Camadas no formato da especificação de estilo do MapLibre (mesmo formato no web e no nativo). */
export function layerSpecs(theme: Theme) {
  const sel = ['==', ['get', 'selected'], 1] as const;
  // Contagem no canto superior direito do marcador, acompanhando o raio dele.
  const badgeOffset = ['interpolate', ['linear'], ['zoom'], 10, ['literal', [7, -7]], 16, ['literal', [10, -10]]];
  return [
    {
      // Halo sob a rota: a linha azul continua visível por cima do vermelho/laranja.
      id: 'spots-heat',
      source: SOURCE.spots,
      type: 'circle' as const,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 10, 16, 34],
        // Vermelho para a lentidão medida agora, laranja para a típica do horário.
        'circle-color': ['case', ['==', ['get', 'live'], 1], LIVE_TRAFFIC_COLOR, '#F97316'],
        'circle-opacity': ['case', ['==', ['get', 'live'], 1], 0.3, 0.22],
        'circle-blur': 0.6,
      },
    },
    {
      // Trajeto percorrido em cinza, a cor das rotas alternativas, que não aparecem durante a navegação.
      id: 'traveled-casing',
      source: SOURCE.traveled,
      type: 'line' as const,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': theme.dark ? '#1E293B' : '#64748B',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 7, 16, 15],
      },
    },
    {
      id: 'traveled-line',
      source: SOURCE.traveled,
      type: 'line' as const,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': theme.routeAlt,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4.5, 16, 10],
      },
    },
    {
      id: 'routes-casing',
      source: SOURCE.routes,
      type: 'line' as const,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', sel, theme.dark ? '#0B2A73' : '#0B3BB8', theme.dark ? '#1E293B' : '#64748B'],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['case', sel, 7, 5], 16, ['case', sel, 15, 10]],
      },
    },
    {
      id: 'routes-line',
      source: SOURCE.routes,
      type: 'line' as const,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', sel, theme.primary, theme.routeAlt],
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['case', sel, 4.5, 3], 16, ['case', sel, 10, 6.5]],
      },
    },
    {
      id: 'traffic-live',
      source: SOURCE.traffic,
      type: 'line' as const,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': LIVE_TRAFFIC_COLOR,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 16, 7],
      },
    },
    {
      id: 'alerts-dot',
      source: SOURCE.alerts,
      type: 'circle' as const,
      layout: { 'circle-sort-key': ['get', 'sort'] },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 9, 16, 14],
        'circle-color': ['get', 'color'],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 2.5,
      },
    },
    {
      id: 'alerts-icon',
      source: SOURCE.alerts,
      type: 'symbol' as const,
      layout: {
        'icon-image': ['get', 'icon'],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 13 / GLYPH_IMAGE_SIZE, 16, 19 / GLYPH_IMAGE_SIZE],
        // Alerta é aviso de segurança: nenhum some por colisão com outro símbolo.
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['get', 'sort'],
      },
    },
    {
      id: 'alerts-badge',
      source: SOURCE.alerts,
      type: 'circle' as const,
      filter: ['>', ['get', 'count'], 1],
      layout: { 'circle-sort-key': ['get', 'sort'] },
      paint: {
        'circle-radius': 8,
        'circle-color': '#0E1726',
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 1.5,
        'circle-translate': badgeOffset,
      },
    },
    {
      id: 'alerts-badge-count',
      source: SOURCE.alerts,
      type: 'symbol' as const,
      filter: ['>', ['get', 'count'], 1],
      layout: {
        'icon-image': ['get', 'countIcon'],
        'icon-size': 13 / GLYPH_IMAGE_SIZE,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['get', 'sort'],
      },
      paint: { 'icon-translate': badgeOffset },
    },
    {
      // Círculo de incerteza em metros: o raio em pixels dobra a cada nível de zoom.
      id: 'points-accuracy',
      source: SOURCE.points,
      type: 'circle' as const,
      filter: ['all', ['==', ['get', 'kind'], 'puck'], ['has', 'accuracyPx22']],
      paint: {
        'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 0, 0, 22, ['get', 'accuracyPx22']],
        'circle-color': theme.primary,
        'circle-opacity': 0.12,
        'circle-stroke-color': theme.primary,
        'circle-stroke-opacity': 0.45,
        'circle-stroke-width': 1,
        'circle-pitch-alignment': 'map',
        'circle-pitch-scale': 'map',
      },
    },
    {
      // Sem precisão (navegação, que mostra o ponto na rota), fica o halo fixo de antes.
      id: 'points-halo',
      source: SOURCE.points,
      type: 'circle' as const,
      filter: ['all', ['==', ['get', 'kind'], 'puck'], ['!', ['has', 'accuracyPx22']]],
      paint: { 'circle-radius': 22, 'circle-color': theme.primary, 'circle-opacity': 0.18 },
    },
    {
      id: 'points-dot',
      source: SOURCE.points,
      type: 'circle' as const,
      paint: {
        'circle-radius': ['match', ['get', 'kind'], 'puck', 9, 'dest', 9, 7],
        'circle-color': ['match', ['get', 'kind'], 'puck', theme.primary, 'dest', '#E11D48', theme.learn],
        'circle-stroke-color': '#FFFFFF',
        'circle-stroke-width': 3,
      },
    },
  ];
}
