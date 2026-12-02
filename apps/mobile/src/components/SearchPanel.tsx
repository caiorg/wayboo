import type { LatLon } from '@wayboo/core';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { api, type GeocodeResult } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import { Icon, shadow, T } from './ui';

/** Exemplo mostrado na dica do copiloto; o placeholder não cabe em telas estreitas. */
const ASK_EXAMPLE = 'pro trabalho sem pedágio';

/** Frases que indicam pedido em linguagem natural, não só um endereço. */
const NATURAL = /\b(me leva|quero|preciso|sem|evit|passando|parando|chegar|sair|pra casa|pro trabalho|caminho de sempre)\b/i;

export function SearchPanel({
  near,
  onPick,
  onAsk,
  busy,
}: {
  near: LatLon | null;
  onPick: (r: GeocodeResult) => void;
  onAsk: (text: string) => void;
  busy: boolean;
}) {
  const t = useTheme();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(blurTimer.current), []);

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
    Keyboard.dismiss();
    setFocused(false);
    onAsk(text);
  };

  /** Foco na entrada ou na dica mantém o painel aberto; sair dos dois fecha após o toque ser processado. */
  const keepOpen = () => {
    clearTimeout(blurTimer.current);
    setFocused(true);
  };
  const closeSoon = () => {
    blurTimer.current = setTimeout(() => setFocused(false), 200);
  };

  const showList = focused && q.trim().length >= 3;
  const showHint = focused && !showList;

  return (
    <View style={[styles.wrap, { backgroundColor: t.surface }, shadow(t)]}>
      <View style={styles.row}>
        <Icon name="magnify" color={t.textMuted} />
        <TextInput
          ref={input}
          value={q}
          onChangeText={setQ}
          onFocus={keepOpen}
          onBlur={closeSoon}
          onSubmitEditing={() => (results[0] && !NATURAL.test(q) ? onPick(results[0]) : ask())}
          placeholder="Para onde?"
          placeholderTextColor={t.textMuted}
          returnKeyType="search"
          style={[styles.input, { color: t.text }]}
          accessibilityLabel="Buscar destino"
        />
        {loading || busy ? <ActivityIndicator color={t.primary} /> : null}
        {q ? (
          <Pressable accessibilityLabel="Limpar busca" onPress={() => setQ('')} hitSlop={8}>
            <Icon name="close-circle" color={t.textMuted} size={20} />
          </Pressable>
        ) : null}
      </View>
      {showHint ? (
        <View style={[styles.list, { borderTopColor: t.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Usar exemplo: ${ASK_EXAMPLE}`}
            onFocus={keepOpen}
            onBlur={closeSoon}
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
        <View style={[styles.list, { borderTopColor: t.border }]}>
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
          {results.slice(0, 6).map((r, i) => (
            <Pressable
              key={`${r.lat},${r.lon},${i}`}
              onPress={() => {
                Keyboard.dismiss();
                setFocused(false);
                setQ(r.name);
                onPick(r);
              }}
              style={({ pressed }) => [styles.item, pressed && { backgroundColor: t.surfaceAlt }]}
            >
              <View style={[styles.badge, { backgroundColor: t.surfaceAlt }]}>
                <Icon name="map-marker-outline" color={t.textMuted} size={18} />
              </View>
              <View style={{ flex: 1 }}>
                <T numberOfLines={1}>{r.name}</T>
                {r.label ? (
                  <T variant="caption" numberOfLines={1}>
                    {r.label}
                  </T>
                ) : null}
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderRadius: 20, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 56 },
  input: { flex: 1, fontSize: 16, fontWeight: '500', height: '100%', outlineStyle: 'none' } as never,
  list: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  badge: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
