import { MaterialCommunityIcons } from '@expo/vector-icons';
import { AttributionControl, Map as MlMap, setWorkerUrl, type GeoJSONSource, type LayerSpecification, type MapMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import './MapView.web.css';
import { ALERT_LAYERS, alertIdOf, buildSources, GLYPH_IMAGE_SIZE, layerSpecs, MAP_GLYPHS, revealCenter, revealTarget, SOURCE, type MapViewProps } from './mapData';

// O Metro não resolve o worker que o maplibre-gl 6 carrega via import.meta.url.
// O postinstall copia o arquivo para public/, que o Expo serve na raiz.
setWorkerUrl('/maplibre-gl-worker.mjs');

type GlyphImage = { data: ImageData; pixelRatio: number };

/** O expo-font não rasteriza glifos na web; desenha cada um num canvas com a fonte de ícones. */
let glyphImages: Promise<Record<string, GlyphImage>> | null = null;
function loadGlyphImages(): Promise<Record<string, GlyphImage>> {
  glyphImages ??= (async () => {
    const family = MaterialCommunityIcons.getFontFamily();
    const pixelRatio = Math.max(1, Math.round(window.devicePixelRatio || 1));
    const side = GLYPH_IMAGE_SIZE * pixelRatio;
    await MaterialCommunityIcons.loadFont();
    await document.fonts.load(`${side}px "${family}"`);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D indisponível');
    const glyphMap = MaterialCommunityIcons.glyphMap as Record<string, number>;
    const out: Record<string, GlyphImage> = {};
    for (const [id, glyph] of Object.entries(MAP_GLYPHS)) {
      const code = glyphMap[glyph];
      if (code === undefined) continue;
      ctx.clearRect(0, 0, side, side);
      ctx.font = `${side}px "${family}"`;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String.fromCodePoint(code), side / 2, side / 2);
      out[id] = { data: ctx.getImageData(0, 0, side, side), pixelRatio };
    }
    return out;
  })().catch((e: unknown) => {
    glyphImages = null;
    throw e;
  });
  return glyphImages;
}

/** Implementação web com maplibre-gl. Mesmas camadas e fontes da versão nativa. */
export function MapView({ theme, data, camera, initialCenter, onLongPress, onUserPan, onCenterChange, onAlertPress, attributionInset }: MapViewProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const latest = useRef({ data, theme, onLongPress, onUserPan, onCenterChange, onAlertPress });
  // Depois de cada commit e antes dos eventos do usuário: uma renderização descartada não vaza para os handlers.
  useLayoutEffect(() => {
    latest.current = { data, theme, onLongPress, onUserPan, onCenterChange, onAlertPress };
  });

  const install = (m: MlMap) => {
    const sources = buildSources(latest.current.data);
    for (const key of Object.keys(SOURCE) as (keyof typeof SOURCE)[]) {
      if (!m.getSource(SOURCE[key])) m.addSource(SOURCE[key], { type: 'geojson', data: sources[key] });
    }
    for (const l of layerSpecs(latest.current.theme)) {
      if (!m.getLayer(l.id)) m.addLayer(l as unknown as LayerSpecification);
    }
    // Trocar o estilo apaga as imagens também. Sem elas, ficam só as bolinhas coloridas.
    loadGlyphImages()
      .then((imgs) => {
        if (map.current !== m) return;
        for (const [id, img] of Object.entries(imgs)) {
          if (!m.hasImage(id)) m.addImage(id, img.data, { pixelRatio: img.pixelRatio });
        }
      })
      .catch((e: unknown) => console.warn('Ícones dos alertas indisponíveis', e));
  };

  useEffect(() => {
    if (!el.current) return;
    const m = new MlMap({
      container: el.current,
      style: theme.mapStyle,
      center: initialCenter,
      zoom: 13,
      attributionControl: false,
    });
    // No mesmo canto que o nativo. O botão de recentralizar fica à direita.
    m.addControl(new AttributionControl({ compact: true }), 'bottom-left');
    map.current = m;
    m.on('style.load', () => install(m));
    m.on('contextmenu', (e: MapMouseEvent) => latest.current.onLongPress?.({ lat: e.lngLat.lat, lon: e.lngLat.lng }));
    m.on('dragstart', () => latest.current.onUserPan?.());
    // Só movimentos do usuário trazem `originalEvent`; os do `fitBounds` e do `easeTo` do app, não.
    m.on('moveend', (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      const c = m.getCenter();
      latest.current.onCenterChange?.([c.lng, c.lat]);
    });
    // Caixa de 24 px em volta do toque: o marcador tem 9 a 14 px de raio, pouco para o dedo.
    // No nativo, o `GeoJSONSource` já usa 44 px. Filtra as camadas a cada toque porque trocar o estilo as recria.
    m.on('click', (e: MapMouseEvent) => {
      const layers = ALERT_LAYERS.filter((id) => m.getLayer(id));
      if (!layers.length) return;
      const { x, y } = e.point;
      const id = alertIdOf(m.queryRenderedFeatures([[x - 12, y - 12], [x + 12, y + 12]], { layers }));
      if (id) latest.current.onAlertPress?.(id);
    });
    m.on('mouseenter', ALERT_LAYERS, () => (m.getCanvas().style.cursor = 'pointer'));
    m.on('mouseleave', ALERT_LAYERS, () => (m.getCanvas().style.cursor = ''));
    return () => {
      m.remove();
      map.current = null;
    };
    // O mapa é criado uma vez; tema e dados são aplicados pelos efeitos abaixo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Trocar o estilo apaga fontes/camadas; o handler de style.load as recria.
    map.current?.setStyle(theme.mapStyle);
  }, [theme.mapStyle]);

  useEffect(() => {
    const m = map.current;
    // Não usar isStyleLoaded(): ele fica false enquanto tiles carregam. Se a fonte ainda
    // não existe, o handler de style.load instala os dados mais recentes.
    if (!m) return;
    const sources = buildSources(data);
    for (const key of Object.keys(SOURCE) as (keyof typeof SOURCE)[]) {
      (m.getSource(SOURCE[key]) as GeoJSONSource | undefined)?.setData(sources[key]);
    }
  }, [data]);

  useEffect(() => {
    const m = map.current;
    if (!m || !camera) return;
    if (camera.type === 'fit') {
      m.fitBounds(
        [
          [camera.bounds[0], camera.bounds[1]],
          [camera.bounds[2], camera.bounds[3]],
        ],
        { padding: camera.padding, duration: 700, bearing: 0, pitch: 0 },
      );
    } else if (camera.type === 'follow') {
      m.easeTo({ center: camera.center, bearing: camera.bearing, zoom: camera.zoom, pitch: camera.pitch, duration: 900, easing: (t) => t });
    } else if (camera.type === 'reveal') {
      // Sem `padding` no easeTo: no maplibre-gl ele fica gravado no mapa e deslocaria o `follow` seguinte.
      const box = m.getContainer();
      const to = revealTarget(m.project(camera.point), { width: box.clientWidth, height: box.clientHeight }, camera.inset, camera.always);
      if (to) {
        const ground = m.unproject([to.x, to.y]);
        const center = m.getCenter();
        m.easeTo({ center: revealCenter([center.lng, center.lat], camera.point, [ground.lng, ground.lat]), duration: 500 });
      }
    } else {
      m.flyTo({ center: camera.center, zoom: camera.zoom, duration: 800 });
    }
  }, [camera]);

  const insetBottom = Math.round(attributionInset?.bottom ?? 0);
  const insetLeft = Math.round(attributionInset?.left ?? 0);
  const insetRight = Math.round(attributionInset?.right ?? 0);
  useEffect(() => {
    const corner = el.current?.querySelector<HTMLElement>('.maplibregl-ctrl-bottom-left');
    if (!corner) return;
    // Com `right`, o canto ganha largura fixa e o texto aberto quebra linha em vez de passar por baixo dos botões.
    corner.style.bottom = `${insetBottom}px`;
    corner.style.left = `${insetLeft}px`;
    corner.style.right = `${insetRight}px`;
  }, [insetBottom, insetLeft, insetRight]);

  // `classList`, não `className`: o React reescreveria o atributo e apagaria o `maplibregl-map` que o maplibre põe neste elemento.
  useEffect(() => {
    el.current?.classList.toggle('wayboo-map-dark', theme.dark);
  }, [theme.dark]);

  // As variáveis só valem com a classe; no tema claro fica o CSS do maplibre.
  const attribVars = theme.dark
    ? ({ '--map-attrib-bg': theme.surface, '--map-attrib-text': theme.text, '--map-attrib-link': theme.textMuted } as CSSProperties)
    : undefined;
  // `zIndex: 0` prende o z-index 2 dos controles do maplibre dentro do mapa: os painéis por cima recebem o toque.
  return <div ref={el} style={{ position: 'absolute', inset: 0, zIndex: 0, ...attribVars }} />;
}
