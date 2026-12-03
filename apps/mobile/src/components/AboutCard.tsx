import { useUpdates } from 'expo-updates';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Button, Card, T } from '@/components/ui';
import { aboutInfo, applyUpdate, findUpdate, pendingState, type UpdateState } from '@/lib/appUpdates';
import { useTheme } from '@/lib/theme';

/** `onVersionPress`: toque na linha da versão, ponto de entrada de recursos escondidos (ex.: modo desenvolvedor, #225). */
export function AboutCard({ onVersionPress }: { onVersionPress?: () => void }) {
  const t = useTheme();
  const info = useMemo(() => aboutInfo(), []);
  const { isUpdatePending } = useUpdates();
  const [state, setState] = useState<UpdateState>({ status: 'idle' });
  // Um update baixado na abertura aparece como pronto até o usuário procurar de novo.
  const shown = state.status === 'idle' && info.canCheck && isUpdatePending ? pendingState() : state;

  const check = async () => {
    setState({ status: 'checking' });
    setState(await findUpdate());
  };
  const restart = async () => {
    setState({ status: 'restarting' });
    setState(await applyUpdate());
  };

  const version = (
    <View style={styles.row}>
      <T>Versão</T>
      <T color={t.textMuted}>{info.version}</T>
    </View>
  );

  return (
    <Card style={{ gap: 10 }}>
      <T variant="title">Sobre</T>
      {onVersionPress ? (
        <Pressable onPress={onVersionPress} accessibilityLabel={`Versão ${info.version}`}>
          {version}
        </Pressable>
      ) : (
        version
      )}
      {info.rows.map((r) => (
        <View key={r.label} style={styles.row}>
          <T>{r.label}</T>
          <T variant={r.mono ? 'caption' : 'body'} color={t.textMuted} style={[styles.value, r.mono && styles.mono]}>
            {r.value}
          </T>
        </View>
      ))}
      {info.note ? <T variant="caption">{info.note}</T> : null}
      {info.canCheck ? (
        shown.status === 'ready' || shown.status === 'restarting' ? (
          <Button label="Reiniciar e aplicar" icon="restart" loading={shown.status === 'restarting'} onPress={() => void restart()} />
        ) : (
          <Button label="Procurar atualização" kind="secondary" icon="cloud-download-outline" loading={shown.status === 'checking'} onPress={() => void check()} />
        )
      ) : null}
      {'message' in shown ? (
        <T variant="caption" color={shown.status === 'error' ? t.danger : undefined}>
          {shown.message}
        </T>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 },
  value: { flexShrink: 1, textAlign: 'right' },
  mono: { fontFamily: 'monospace' },
});
