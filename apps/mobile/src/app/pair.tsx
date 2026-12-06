import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet } from 'react-native';
import { Button, Card, Field, T } from '@/components/ui';
import { api } from '@/lib/api';
import { pairingCodeInput, pairingErrorMessage, typingPairingCode } from '@/lib/pairing';
import { useTheme } from '@/lib/theme';

/**
 * Ajustes > Aparelhos conectados > Entrar com código. Também abre pelo link do QR (`wayboo://pair?code=...`). O link só
 * preenche o campo: conectar sempre exige o toque, porque um QR de outra pessoa levaria este aparelho para a conta dela.
 */
export default function PairScreen() {
  const t = useTheme();
  const params = useLocalSearchParams<{ code?: string }>();
  const fromLink = typeof params.code === 'string' ? params.code : '';
  const [code, setCode] = useState(() => typingPairingCode(fromLink));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // Outro link com a tela já aberta.
  useEffect(() => {
    if (!fromLink) return;
    setCode(typingPairingCode(fromLink));
    setDone(false);
    setMsg(null);
  }, [fromLink]);

  const submit = async () => {
    const valid = pairingCodeInput(code);
    if (!valid) return setMsg('O código tem 8 letras e números, como ABCD-EFGH.');
    setBusy(true);
    setMsg(null);
    try {
      await api.pair(valid);
      setDone(true);
      AccessibilityInfo.announceForAccessibility('Aparelho conectado.');
    } catch (e) {
      setMsg(pairingErrorMessage(e));
    }
    setBusy(false);
  };

  const back = () => (router.canGoBack() ? router.back() : router.replace('/settings'));

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Card style={{ gap: 12 }}>
        <T variant="title">Entrar com código</T>
        {done ? (
          <>
            <T>Pronto. Este aparelho agora usa a mesma conta do outro.</T>
            <Button label="Voltar aos ajustes" icon="check" onPress={back} />
          </>
        ) : (
          <>
            <T variant="caption">No aparelho que já usa a conta, vá em Ajustes e toque em "Conectar outro aparelho". Digite aqui o código que aparecer.</T>
            <Field
              value={code}
              onChangeText={(v) => setCode(typingPairingCode(v))}
              onSubmitEditing={() => void submit()}
              placeholder="ABCD-EFGH"
              autoCapitalize="characters"
              autoComplete="off"
              returnKeyType="go"
              accessibilityLabel="Código de pareamento"
              style={styles.code}
            />
            <T variant="caption" color={t.text}>
              Este aparelho passa a usar a conta do outro. Quem usa o outro aparelho vê as viagens feitas neste. O histórico que este aparelho tem hoje no
              servidor é apagado, a menos que a conta atual dele esteja conectada a mais algum aparelho. Use só um código seu ou de alguém em quem você
              confia.
            </T>
            <Button label="Conectar a esta conta" icon="cellphone-link" loading={busy} onPress={() => void submit()} />
            {msg ? (
              <T variant="caption" color={t.danger}>
                {msg}
              </T>
            ) : null}
          </>
        )}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' },
  code: { fontFamily: 'monospace', fontSize: 22, letterSpacing: 2, textAlign: 'center' },
});
