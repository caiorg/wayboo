import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Camera, GeoJSONSource, Images, Layer, Map, type CameraRef, type ImageEntry, type LayerProps, type MapRef } from '@maplibre/maplibre-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';
import { alertIdOf, buildSources, GLYPH_IMAGE_SIZE, layerSpecs, MAP_GLYPHS, revealCenter, revealTarget, SOURCE, type MapViewProps } from './mapData';

type GlyphName = keyof typeof MaterialCommunityIcons.glyphMap;

/** Rasteriza os glifos de MAP_GLYPHS uma vez por sessão (o expo-font devolve um PNG em cache). */
let glyphImages: Promise<Record<string, ImageEntry>> | null = null;
function loadGlyphImages(): Promise<Record<string, ImageEntry>> {
  glyphImages ??= Promise.all(
    Object.entries(MAP_GLYPHS).map(async ([id, glyph]) => {
      const src = await MaterialCommunityIcons.getImageSource(glyph as GlyphName, GLYPH_IMAGE_SIZE, '#FFFFFF');
      return src ? ([[id, { source: src }]] as const) : [];
    }),
  )
    .then((entries) => Object.fromEntries(entries.flat()))
    .catch((e: unknown) => {
      glyphImages = null;
      throw e;
    });
  return glyphImages;
}

/** Implementação nativa (iOS/Android). A versão web fica em MapView.web.tsx. */
export function MapView({ theme, data, camera, initialCenter, onLongPress, onUserPan, onCenterChange, onAlertPress, attributionInset }: MapViewProps) {
  const cameraRef = useRef<CameraRef>(null);
  const mapRef = useRef<MapRef>(null);
  const size = useRef<{ width: number; height: number } | null>(null);
  const sources = useMemo(() => buildSources(data), [data]);
  const layers = useMemo(() => layerSpecs(theme), [theme]);
  const [images, setImages] = useState<Record<string, ImageEntry>>({});

  useEffect(() => {
    let live = true;
    // Sem as imagens, o mapa mostra só as bolinhas coloridas dos alertas.
    loadGlyphImages()
      .then((imgs) => live && setImages(imgs))
      .catch((e: unknown) => console.warn('Ícones dos alertas indisponíveis', e));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const c = cameraRef.current;
    if (!c || !camera) return;
    // Um comando novo cancela o `reveal` que ainda espera a projeção, para ele não sobrescrever um `follow`.
    let cancelled = false;
    if (camera.type === 'fit') {
      c.fitBounds(camera.bounds, { padding: camera.padding, duration: 700 });
    } else if (camera.type === 'follow') {
      c.easeTo({ center: camera.center, bearing: camera.bearing, zoom: camera.zoom, pitch: camera.pitch, duration: 900, easing: 'linear' });
    } else if (camera.type === 'reveal') {
      const m = mapRef.current;
      const box = size.current;
      if (!m || !box) return;
      const { point, inset, always } = camera;
      m.project(point)
        .then(async ([x, y]) => {
          const to = revealTarget({ x, y }, box, inset, always);
          if (!to) return;
          const [ground, center] = await Promise.all([m.unproject([to.x, to.y]), m.getCenter()]);
          if (cancelled) return;
          c.easeTo({ center: revealCenter(center, point, ground), duration: 500 });
        })
        .catch((e: unknown) => console.warn('Não deu para mostrar o marcador acima da folha', e));
    } else {
      c.flyTo({ center: camera.center, zoom: camera.zoom, duration: 800 });
    }
    return () => {
      cancelled = true;
    };
  }, [camera]);

  return (
    <Map
      ref={mapRef}
      onLayout={(e) => (size.current = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      style={StyleSheet.absoluteFill}
      mapStyle={theme.mapStyle}
      logo={false}
      attribution
      attributionPosition={{ bottom: Math.round(attributionInset?.bottom ?? 0) + 8, left: Math.round(attributionInset?.left ?? 0) + 8 }}
      compass={false}
      onLongPress={(e) => onLongPress?.({ lon: e.nativeEvent.lngLat[0], lat: e.nativeEvent.lngLat[1] })}
      onRegionWillChange={(e) => {
        if (e.nativeEvent.userInteraction) onUserPan?.();
      }}
      onRegionDidChange={(e) => {
        if (e.nativeEvent.userInteraction) onCenterChange?.([e.nativeEvent.center[0], e.nativeEvent.center[1]]);
      }}
    >
      <Camera ref={cameraRef} initialViewState={{ center: initialCenter, zoom: 13 }} />
      <Images images={images} />
      {(Object.keys(SOURCE) as (keyof typeof SOURCE)[]).map((key) => (
        <GeoJSONSource
          key={key}
          id={SOURCE[key]}
          data={sources[key]}
          onPress={
            key === 'alerts'
              ? (e) => {
                  const id = alertIdOf(e.nativeEvent.features);
                  if (!id) return;
                  e.stopPropagation();
                  onAlertPress?.(id);
                }
              : undefined
          }
        >
          {layers
            .filter((l) => l.source === SOURCE[key])
            .map(({ source: _source, ...l }) => (
              <Layer key={l.id} {...(l as unknown as LayerProps)} />
            ))}
        </GeoJSONSource>
      ))}
    </Map>
  );
}
