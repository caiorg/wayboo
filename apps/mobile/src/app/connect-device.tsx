import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet } from 'react-native';
import { QrCode } from '@/components/QrCode';
import { Button, Card, T } from '@/components/ui';
import { api, type PairingCode } from '@/lib/api';
import { countdown, pairingErrorMessage, secondsLeft } from '@/lib/pairing';
import { normalizeApiUrl, useSettings } from '@/lib/store';
import { useTheme } from '@/lib/theme';

/** Intervalo da consulta a `GET /devices` enquanto o código vale, para avisar quando o outro aparelho entrar. */
const POLL_MS = 3000;

/** Ajustes > Aparelhos conectados > Conectar outro aparelho: gera o código de pareamento e mostra o QR. */
export default function ConnectDeviceScreen() {
  const t = useTheme();
  const apiUrl = useSettings((s) => normalizeApiUrl(s.apiUrl));
  const localId = useSettings((s) => s.userId);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
  // Aparelhos de antes do código: um id que não está aqui é o aparelho que entrou.
  const known = useRef<Set<string>>(new Set());
  // Só a geração mais recente vale; trocar de servidor ou de identidade também invalida a anterior.
  const gen = useRef(0);
  const expired = pairing !== null && left === 0;

  const generate = async () => {
    const g = ++gen.current;
    setBusy(true);
    setError(null);
    setJoined(false);
    try {
      const { devices } = await api.devices();
      // Uma geração já substituída não pede código: o novo apagaria o que está na tela.
      if (g !== gen.current) return;
      const code = await api.pairingCode();
      if (g !== gen.current) return;
      known.current = new Set(devices.map((d) => d.id));
      setPairing(code);
      setLeft(secondsLeft(code.expiresAt));
    } catch (e) {
      if (g !== gen.current) return;
      setPairing(null);
      setError(pairingErrorMessage(e));
    }
    setBusy(false);
  };

  useEffect(() => {
    setPairing(null);
    void generate();
    // O código era do servidor ou da conta anterior.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiUrl, localId]);

  useEffect(() => {
    if (!pairing || joined) return;
    const timer = setInterval(() => setLeft(secondsLeft(pairing.expiresAt)), 1000);
    return () => clearInterval(timer);
  }, [pairing, joined]);

  useEffect(() => {
    if (!pairing || joined || expired) return;
    const g = gen.current;
    const timer = setInterval(() => {
      api
        .devices()
        .then(({ devices }) => {
          if (g !== gen.current || !devices.some((d) => !known.current.has(d.id))) return;
          setJoined(true);
          AccessibilityInfo.announceForAccessibility('Aparelho conectado.');
        })
        // Sem conexão agora: a próxima volta tenta de novo.
        .catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pairing, joined, expired]);

  const again = <Button label="Gerar outro código" kind={expired || error ? 'primary' : 'secondary'} icon="refresh" loading={busy} onPress={() => void generate()} />;

  let body;
  if (joined) {
    body = (
      <>
        <T>Aparelho conectado.</T>
        <T variant="caption">Ele já aparece em Ajustes, na lista de aparelhos conectados. O código não vale mais.</T>
        <Button label="Voltar aos ajustes" icon="check" onPress={() => router.back()} />
      </>
    );
  } else if (pairing && !expired) {
    body = (
      <>
        <T variant="caption">
          No outro aparelho, abra o Wayboo, vá em Ajustes e toque em "Entrar com código". Se preferir, aponte a câmera do outro aparelho para o QR.
        </T>
        <QrCode value={Linking.createURL('pair', { queryParams: { code: pairing.code } })} label={`QR com o código ${pairing.code}`} />
        <T selectable variant="display" color={t.text} style={styles.code}>
          {pairing.code}
        </T>
        <T variant="caption" style={{ textAlign: 'center' }}>
          Vale por mais {countdown(left)} e serve uma vez só.
        </T>
        {again}
      </>
    );
  } else if (expired) {
    body = (
      <>
        <T variant="caption">O código venceu sem ser usado.</T>
        {again}
      </>
    );
  } else if (error) {
    body = (
      <>
        <T variant="caption" color={t.danger}>
          {error}
        </T>
        {again}
      </>
    );
  } else {
    body = <T variant="caption">Gerando o código…</T>;
  }

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.content}>
      <Card style={{ gap: 12 }}>
        <T variant="title">Conectar outro aparelho</T>
        <T variant="caption">
          O outro aparelho passa a usar esta conta, com o histórico, os lugares e as preferências. As viagens feitas nele também ensinam esta conta.
          Mostre o código só para quem pode ver suas viagens.
        </T>
        {body}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' },
  code: { fontFamily: 'monospace', textAlign: 'center', letterSpacing: 2 },
});
