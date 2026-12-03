import { formatDistancePtBR, NEARBY_M, type LatLon } from '@wayboo/core';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, type GeocodeResult } from '@/lib/api';
import { listMaxHeight, subscribeCloseKeys, subscribeKeyboardTop } from '@/lib/searchPanel';
import { useTheme } from '@/lib/theme';
import { Icon, shadow, T } from './ui';

/** Exemplo mostrado na dica do copiloto; o placeholder não cabe em telas estreitas. */
const ASK_EXAMPLE = 'pro trabalho sem pedágio';

/** Frases que indicam pedido em linguagem natural, não só um endereço. */
const NATURAL = /\b(me leva|quero|preciso|sem|evit|passando|parando|chegar|sair|pra casa|pro trabalho|caminho de sempre)\b/i;

/** Altura da linha do campo; a lista começa logo abaixo. */
const ROW_HEIGHT = 56;

/**
 * Campo de busca com lista de resultados. A tela controla `open` para cobrir o mapa com um fundo que fecha o painel.
 * Fechar (seta do campo, voltar do Android, Esc na web, toque fora) recolhe o teclado e mantém o texto digitado:
 * ao reabrir, a busca continua de onde parou. O "x" do campo limpa o texto.
 */
export function SearchPanel({
  near,
  onPick,
  onAsk,
  busy,
  open,
  onOpenChange,
}: {
  near: LatLon | null;
  onPick: (r: GeocodeResult) => void;
  onAsk: (text: string) => void;
  busy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyboardTop, setKeyboardTop] = useState<number | null>(null);
  const [listTop, setListTop] = useState(ROW_HEIGHT);
  const seq = useRef(0);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const wrap = useRef<ComponentRef<typeof View>>(null);

  useEffect(() => subscribeKeyboardTop(setKeyboardTop), []);

  // Fechado por qualquer caminho, inclusive pelo fundo da tela: tira o foco do campo e recolhe o teclado.
  useEffect(() => {
    if (open) return subscribeCloseKeys(() => onOpenChange(false));
    if (input.current?.isFocused()) input.current.blur();
    Keyboard.dismiss();
  }, [open, onOpenChange]);

  // Duas casas (~1 km), como o servidor usa: cada leitura do GPS não reinicia a espera nem refaz a busca.
  const nearLat = near ? Math.round(near.lat * 100) / 100 : null;
  const nearLon = near ? Math.round(near.lon * 100) / 100 : null;

  useEffect(() => {
    const text = q.trim();
    if (text.length < 3 || NATURAL.test(text)) {
      setResults([]);
      return;
    }
    const id = ++seq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.geocode(text, nearLat !== null && nearLon !== null ? { lat: nearLat, lon: nearLon } : undefined);
        if (id === seq.current) setResults(r.results);
      } catch {
        if (id === seq.current) setResults([]);
      } finally {
        if (id === seq.current) setLoading(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [q, nearLat, nearLon]);

  const ask = () => {
    const text = q.trim();
    if (!text) return;
    onOpenChange(false);
    onAsk(text);
  };
  const close = () => onOpenChange(false);
  const pick = (r: GeocodeResult) => {
    onOpenChange(false);
    setQ(r.name);
    onPick(r);
  };

  const showList = open && q.trim().length >= 3;
  // Primeiro resultado longe: o Enter não escolhe um lugar a milhares de km; vai ao copiloto, que diz que não achou.
  const far = (r: GeocodeResult) => r.distanceM !== undefined && r.distanceM > NEARBY_M;
  const noneNear = results.length > 0 && results.every(far);
  const showHint = open && !showList;
  const maxHeight = listMaxHeight(height, keyboardTop, listTop, insets.bottom);

  return (
    <View
      ref={wrap}
      onLayout={() => wrap.current?.measureInWindow((_x, y) => setListTop(y + ROW_HEIGHT))}
      onAccessibilityEscape={open ? close : undefined}
      style={[styles.wrap, { backgroundColor: t.surface }, shadow(t)]}
    >
      <View style={styles.row}>
        {open ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Fechar busca" onPress={close} hitSlop={8}>
            <Icon name="arrow-left" color={t.text} />
          </Pressable>
        ) : (
          <Icon name="magnify" color={t.textMuted} />
        )}
        <TextInput
          ref={input}
          value={q}
          onChangeText={setQ}
          onFocus={() => onOpenChange(true)}
          onSubmitEditing={() => (results[0] && !far(results[0]) && !NATURAL.test(q) ? pick(results[0]) : ask())}
          placeholder="Para onde?"
          placeholderTextColor={t.textMuted}
          returnKeyType="search"
          style={[styles.input, { color: t.text }]}
          accessibilityLabel="Buscar destino"
        />
        {loading || busy ? <ActivityIndicator color={t.primary} /> : null}
        {q ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Limpar busca" onPress={() => setQ('')} hitSlop={8}>
            <Icon name="close-circle" color={t.textMuted} size={20} />
          </Pressable>
        ) : null}
      </View>
      {showHint ? (
        <View style={[styles.list, { borderTopColor: t.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Usar exemplo: ${ASK_EXAMPLE}`}
            onPress={() => {
              setQ(ASK_EXAMPLE);
              input.current?.focus();
            }}
            style={({ pressed }) => [styles.item, pressed && { backgroundColor: t.surfaceAlt }]}
          >
            <View style={[styles.badge, { backgroundColor: t.learnSoft }]}>
              <Icon name="creation" color={t.learn} size={18} />
            </View>
            <View style={{ flex: 1 }}>
              <T numberOfLines={1}>Ou peça ao copiloto</T>
              <T variant="caption" numberOfLines={1}>
                Ex.: "{ASK_EXAMPLE}"
              </T>
            </View>
          </Pressable>
        </View>
      ) : null}
      {showList ? (
        <ScrollView
          style={[styles.listScroll, { borderTopColor: t.border, maxHeight }]}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
        >
          <Pressable onPress={ask} style={({ pressed }) => [styles.item, pressed && { backgroundColor: t.surfaceAlt }]}>
            <View style={[styles.badge, { backgroundColor: t.learnSoft }]}>
              <Icon name="creation" color={t.learn} size={18} />
            </View>
            <View style={{ flex: 1 }}>
              <T numberOfLines={1}>Pedir ao copiloto</T>
              <T variant="caption" numberOfLines={1}>
                "{q.trim()}"
              </T>
            </View>
          </Pressable>
          {noneNear ? (
            <T variant="caption" style={styles.section}>
              Nada encontrado perto de você
            </T>
          ) : null}
          {results.map((r, i) => (
            <Pressable
              key={`${r.lat},${r.lon},${i}`}
              onPress={() => pick(r)}
              style={({ pressed }) => [styles.item, pressed && { backgroundColor: t.surfaceAlt }]}
            >
              <View style={[styles.badge, { backgroundColor: t.surfaceAlt }]}>
                <Icon name="map-marker-outline" color={t.textMuted} size={18} />
              </View>
              <View style={{ flex: 1 }}>
                <T numberOfLines={1}>{r.name}</T>
                {r.label || r.distanceM !== undefined ? (
                  <T variant="caption" numberOfLines={far(r) ? undefined : 1}>
                    {[r.distanceM !== undefined ? formatDistancePtBR(r.distanceM) : null, r.label].filter(Boolean).join(' · ')}
                  </T>
                ) : null}
              </View>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 20, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 56 },
  input: { flex: 1, fontSize: 16, fontWeight: '500', height: '100%', outlineStyle: 'none' } as never,
  list: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  listScroll: { borderTopWidth: StyleSheet.hairlineWidth, flexGrow: 0 },
  listContent: { paddingVertical: 6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  section: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 2 },
  badge: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
