import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { AboutCard } from '@/components/AboutCard';
import { OfflineMapsCard } from '@/components/OfflineMapsCard';
import { Button, Card, Chip, T } from '@/components/ui';
import { BACKGROUND_LOCATION_SUPPORTED } from '@/lib/backgroundLocation';
import { api, ApiError, LocalSaveError, RegistrationLimitError, type DeviceInfo } from '@/lib/api';
import { exportMyData, type ExportResult } from '@/lib/exportData';
import { tapCounter, tapHint } from '@/lib/devMode';
import { normalizeApiUrl, useSettings, type ThemePref } from '@/lib/store';
import { useTheme } from '@/lib/theme';

const day = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');

export default function SettingsScreen() {
  const t = useTheme();
  const s = useSettings();
  // null enquanto carrega ou sem conexão: o opt-in vive no servidor, não no aparelho.
  const [shareCrowd, setShareCrowd] = useState<boolean | null>(null);
  const [privacyError, setPrivacyError] = useState<string | null>(null);
  // Dois toques: o primeiro arma, o segundo apaga. Alert com botões não funciona na web.
  const [deleteState, setDeleteState] = useState<'idle' | 'confirm' | 'deleting'>('idle');
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  // null enquanto carrega ou sem conexão.
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  // Mesmo padrão de dois toques de "Apagar meus dados": o id armado e o que está em andamento.
  const [deviceConfirm, setDeviceConfirm] = useState<string | null>(null);
  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [deviceMsg, setDeviceMsg] = useState<string | null>(null);
  // Só a consulta mais recente vale, e só para o servidor e a identidade em que começou:
  // a resposta de um servidor anterior ou do usuário antigo não substitui a lista atual.
  const devicesGen = useRef(0);
  const [devHint, setDevHint] = useState<string | null>(null);
  const taps = useRef(tapCounter());

  const versionTap = () => {
    const left = taps.current.tap(Date.now());
    const hint = tapHint(left, s.devMode);
    if (left === 0 && !s.devMode) s.set({ devMode: true });
    setDevHint(hint);
    if (hint) AccessibilityInfo.announceForAccessibility(hint);
  };

  const identity = () => `${normalizeApiUrl(useSettings.getState().apiUrl)} ${useSettings.getState().userId}`;

  const loadDevices = async () => {
    const gen = ++devicesGen.current;
    const started = identity();
    const current = () => gen === devicesGen.current && started === identity();
    try {
      const { devices: list } = await api.devices();
      // Este aparelho primeiro; o servidor ordena por data de registro.
      if (current()) setDevices(list.sort((x, y) => Number(y.current) - Number(x.current)));
    } catch {
      if (!current()) return;
      setDevices(null);
      setDeviceMsg('Não foi possível ler os aparelhos no servidor.');
    }
  };

  const revoke = async (d: DeviceInfo) => {
    if (deviceConfirm !== d.id) {
      setDeviceConfirm(d.id);
      setDeviceMsg(d.current ? 'Toque de novo para sair. Este aparelho vira um usuário novo, sem o histórico.' : 'Toque de novo para desconectar o aparelho.');
      return;
    }
    setDeviceConfirm(null);
    setDeviceBusy(d.id);
    try {
      if (d.current) {
        await api.logout();
        setDeviceMsg('Você saiu. Este aparelho recebeu um identificador novo.');
        void loadPrivacy();
      } else {
        await api.revokeDevice(d.id);
        setDeviceMsg('Aparelho desconectado. O token dele deixou de valer.');
      }
    } catch (e) {
      setDeviceMsg(e instanceof ApiError && e.status !== 0 ? e.message : 'Não foi possível desconectar. Confira a conexão com o servidor.');
    }
    setDeviceBusy(null);
    void loadDevices();
  };

  const exportData = async () => {
    const server = normalizeApiUrl(useSettings.getState().apiUrl);
    setExporting(true);
    const result = await exportMyData();
    setExporting(false);
    // Trocou de servidor no meio: a mensagem não vale para o atual.
    if (normalizeApiUrl(useSettings.getState().apiUrl) === server) setExportResult(result);
  };

  const loadPrivacy = async () => {
    try {
      setShareCrowd((await api.privacy()).shareCrowd);
      setPrivacyError(null);
    } catch (e) {
      setShareCrowd(null);
      setPrivacyError(e instanceof RegistrationLimitError ? e.message : 'Não foi possível ler a opção no servidor.');
    }
  };

  const changeShareCrowd = async (v: boolean) => {
    const prev = shareCrowd;
    setShareCrowd(v);
    try {
      setShareCrowd((await api.setPrivacy({ shareCrowd: v })).shareCrowd);
      setPrivacyError(null);
    } catch (e) {
      setShareCrowd(prev);
      setPrivacyError(e instanceof RegistrationLimitError ? e.message : 'Não foi possível salvar. Confira a conexão com o servidor.');
    }
  };

  const deleteMyData = async () => {
    if (deleteState === 'idle') {
      setDeleteState('confirm');
      setDeleteMsg('Toque de novo para apagar. Não dá para desfazer.');
      return;
    }
    setDeleteState('deleting');
    try {
      await api.deleteMyData();
      setDeleteMsg('Dados apagados no servidor. Este aparelho recebeu um identificador novo.');
      void loadPrivacy();
      void loadDevices();
    } catch (e) {
      setDeleteMsg(e instanceof LocalSaveError ? e.message : 'Não foi possível apagar. Confira a conexão com o servidor.');
    }
    setDeleteState('idle');
  };

  useEffect(() => {
    void loadPrivacy();
    // Lê a privacidade uma vez ao abrir; a troca de servidor recarrega no efeito abaixo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Aparelhos a cada volta para Ajustes: a tela de conectar ou a de entrar com código pode ter mudado a lista.
  useFocusEffect(
    useCallback(() => {
      void loadDevices();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // Outro servidor, escolhido na área de desenvolvedor: as confirmações e listas eram do anterior.
  const apiUrl = normalizeApiUrl(s.apiUrl);
  const shownServer = useRef(apiUrl);
  useEffect(() => {
    if (shownServer.current === apiUrl) return;
    shownServer.current = apiUrl;
    setDeleteState('idle');
    setDeleteMsg(null);
    setExportResult(null);
    setDeviceConfirm(null);
    setDeviceMsg(null);
    devicesGen.current++;
    setDevices(null);
    void loadPrivacy();
    void loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiUrl]);

  // A identidade mudou (dados apagados, saída ou token revogado em outro aparelho): a lista era do usuário antigo.
  const shownIdentity = useRef(s.userId);
  useEffect(() => {
    if (shownIdentity.current === s.userId) return;
    shownIdentity.current = s.userId;
    devicesGen.current++;
    setDevices(null);
    setDeviceConfirm(null);
    void loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.userId]);

  const row = (label: string, value: boolean, onChange: (v: boolean) => void, hint?: string) => (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <T>{label}</T>
        {hint ? <T variant="caption">{hint}</T> : null}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: t.primary, false: t.border }} accessibilityLabel={label} />
    </View>
  );

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.content}>
      <Card style={{ gap: 14 }}>
        <T variant="title">Navegação</T>
        {row('Instruções por voz', s.voice, (v) => s.set({ voice: v }))}
        {BACKGROUND_LOCATION_SUPPORTED
          ? row(
              'Continuar com a tela bloqueada',
              s.backgroundNav,
              (v) => s.set({ backgroundNav: v }),
              'Usa o GPS em segundo plano só durante a navegação, e não na simulação. No Android, uma notificação fica visível até o fim da viagem.',
            )
          : null}
        {row('Evitar pedágios', s.avoidTolls, (v) => s.set({ avoidTolls: v }), 'O app também aprende isso das suas escolhas.')}
        {row('Evitar rodovias', s.avoidHighways, (v) => s.set({ avoidHighways: v }))}
      </Card>

      <OfflineMapsCard />

      <Card style={{ gap: 10 }}>
        <T variant="title">Privacidade</T>
        <View style={styles.row}>
          <View style={{ flex: 1 }}>
            <T>Contribuir com o trânsito coletivo</T>
            <T variant="caption">Desligado por padrão. Desligado, suas viagens só ensinam o seu app, e você continua usando os tempos que outras pessoas compartilham.</T>
          </View>
          <Switch
            value={shareCrowd ?? false}
            disabled={shareCrowd === null}
            onValueChange={(v) => void changeShareCrowd(v)}
            trackColor={{ true: t.primary, false: t.border }}
            accessibilityLabel="Contribuir com o trânsito coletivo"
          />
        </View>
        <T variant="caption">
          Ligado, o servidor soma ao total coletivo só quanto cada trecho de rua demorou em relação ao previsto, com o tipo de dia e a faixa
          de 30 minutos. Não vão rastro GPS, lugares, horário exato nem o identificador deste aparelho. Ao desligar, as próximas viagens
          deixam de contribuir. O que já foi somado não guarda quem enviou e continua no total.
        </T>
        {privacyError ? <T variant="caption" color={t.danger}>{privacyError}</T> : null}
        <T variant="caption">
          O rastro GPS de cada viagem sai do servidor depois do prazo de retenção (24 horas no padrão); ficam só os tempos aprendidos por trecho, seus lugares e o resumo das viagens.
        </T>
        <Button label="Exportar meus dados" kind="secondary" icon="download" loading={exporting} onPress={() => void exportData()} />
        {exportResult ? <T variant="caption" color={exportResult.ok ? undefined : t.danger}>{exportResult.message}</T> : null}
        <Button
          label={deleteState === 'confirm' ? 'Confirmar: apagar meus dados' : 'Apagar meus dados do servidor'}
          kind="danger"
          icon="delete-outline"
          loading={deleteState === 'deleting'}
          onPress={() => void deleteMyData()}
        />
        {deleteMsg ? <T variant="caption">{deleteMsg}</T> : null}
      </Card>

      <Card style={{ gap: 10 }}>
        <T variant="title">Aparelhos conectados</T>
        {devices?.map((d) => (
          <View key={d.id} style={styles.row}>
            <View style={{ flex: 1 }}>
              <T>{d.current ? 'Este aparelho' : 'Outro aparelho'}</T>
              <T variant="caption">
                Conectado em {day(d.createdAt)}
                {d.lastSeenAt ? ` · último uso em ${day(d.lastSeenAt)}` : ''}
              </T>
            </View>
            <Button
              label={deviceConfirm === d.id ? 'Confirmar' : d.current ? 'Sair' : 'Desconectar'}
              kind={deviceConfirm === d.id ? 'danger' : 'secondary'}
              icon={d.current ? 'logout' : 'link-off'}
              loading={deviceBusy === d.id}
              disabled={devices.length === 1}
              onPress={() => void revoke(d)}
            />
          </View>
        ))}
        {devices?.length === 1 ? (
          <T variant="caption">Este é o único aparelho conectado. Para sair dele, conecte outro aparelho ou use "Apagar meus dados do servidor".</T>
        ) : null}
        {deviceMsg ? <T variant="caption">{deviceMsg}</T> : null}
        <Button label="Conectar outro aparelho" kind="secondary" icon="qrcode" onPress={() => router.push('/connect-device')} />
        <Button label="Entrar com código" kind="secondary" icon="cellphone-link" onPress={() => router.push('/pair')} />
        <T variant="caption">Com o mesmo código, outro aparelho usa esta conta. Ou este aparelho entra na conta de outro.</T>
      </Card>

      <Card style={{ gap: 10 }}>
        <T variant="title">Tema</T>
        <View style={styles.chips}>
          {(['system', 'light', 'dark'] as ThemePref[]).map((p) => (
            <Chip key={p} label={{ system: 'Sistema', light: 'Claro', dark: 'Escuro' }[p]} selected={s.theme === p} onPress={() => s.set({ theme: p })} />
          ))}
        </View>
      </Card>

      {s.devMode ? (
        <Card style={{ gap: 10 }}>
          <T variant="title">Área de desenvolvedor</T>
          <T variant="caption">Servidor, IA própria, detalhes do update e limites do servidor.</T>
          <Button label="Abrir área de desenvolvedor" kind="secondary" icon="code-tags" onPress={() => router.push('/developer')} />
        </Card>
      ) : null}

      <AboutCard onVersionPress={versionTap} hint={devHint} />

      <T variant="caption" style={{ textAlign: 'center' }}>
        Mapas © OpenStreetMap e OpenFreeMap · Rotas Valhalla · Busca Photon · Clima Open-Meteo
      </T>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
