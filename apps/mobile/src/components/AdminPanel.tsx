import { Fragment, useEffect, useRef, useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { QrCode } from '@/components/QrCode';
import { Button, Card, Chip, Field, T } from '@/components/ui';
import { ADMIN_LOG_PAGE, api, ApiError, type AdminDeveloper, type AdminLogEntry, type AdminMe, type AdminSetting, type TotpSetup } from '@/lib/api';
import { accountIdInput, adminErrorMessage, adminStage, logLine, settingInput, shortId, staleAfter, totpInput } from '@/lib/devMode';
import { normalizeApiUrl, useSettings } from '@/lib/store';
import { useTheme } from '@/lib/theme';

const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

/** Semente em grupos de 4, mais fácil de conferir ao digitar no autenticador. */
const grouped = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;

/**
 * Conta as trocas de servidor ou de identidade. Um contador, e não a comparação de URL e id: ir de A para B e voltar
 * para A no meio da chamada também invalida a resposta.
 */
let sessionEpoch = 0;
useSettings.subscribe((now, prev) => {
  if (normalizeApiUrl(now.apiUrl) !== normalizeApiUrl(prev.apiUrl) || now.userId !== prev.userId) sessionEpoch++;
});

/** Roda `fn` com o resultado só se não houve troca de servidor ou de identidade desde o início da chamada. */
async function inSession<T>(call: Promise<T>, fn: (r: T) => void): Promise<void> {
  const started = sessionEpoch;
  const r = await call;
  if (sessionEpoch === started) fn(r);
}

/**
 * Parte da área de desenvolvedor que fala com o servidor. Mostra só a etapa de `GET /admin/me`: sem o papel, a conta
 * não vê limites, registro nem papéis.
 */
export function AdminPanel() {
  const t = useTheme();
  const apiUrl = useSettings((s) => normalizeApiUrl(s.apiUrl));
  const localId = useSettings((s) => s.userId);
  const [me, setMe] = useState<AdminMe | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // A semente vive só nesta tela: da ativação ou de `/admin/totp/setup` até a confirmação.
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  // Só a leitura mais recente vale, como em Ajustes > Aparelhos.
  const gen = useRef(0);

  const loadMe = async () => {
    const g = ++gen.current;
    setLoadError(null);
    try {
      const r = await api.admin.me();
      if (g === gen.current) setMe(r);
    } catch (e) {
      if (g !== gen.current) return;
      setMe(null);
      setLoadError(e instanceof ApiError && e.status === 404 ? 'Este servidor não tem a área de desenvolvedor. Atualize a API.' : adminErrorMessage(e));
    }
  };

  // Outro servidor ou outra identidade: o papel e a semente eram da conta anterior.
  useEffect(() => {
    setMe(null);
    setSetup(null);
    void loadMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiUrl, localId]);

  let body;
  if (!me) {
    body = loadError ? (
      <>
        <T variant="caption" color={t.danger}>
          {loadError}
        </T>
        <Button label="Tentar de novo" kind="secondary" icon="refresh" onPress={() => void loadMe()} />
      </>
    ) : (
      <T variant="caption">Consultando o servidor…</T>
    );
  } else {
    const stage = adminStage(me);
    if (stage === 'activate') body = <Activate onActivated={(r) => (setSetup(r), void loadMe())} onUncertain={() => void loadMe()} />;
    else if (stage === 'no-role') body = <NoRole userId={me.userId} />;
    else if (stage === 'totp') body = <TotpEnroll setup={setup} setSetup={setSetup} onConfirmed={() => (setSetup(null), void loadMe())} onStale={() => void loadMe()} />;
    else return <Ready key={`${apiUrl} ${localId}`} me={me} onStale={() => void loadMe()} />;
  }

  return (
    <Card style={{ gap: 10 }}>
      <T variant="title">Papel de desenvolvedor</T>
      {/* Outra sessão monta as etapas de novo: o estado local delas era do servidor anterior. */}
      <Fragment key={`${apiUrl} ${localId}`}>{body}</Fragment>
    </Card>
  );
}

/** `onUncertain`: a resposta se perdeu e o servidor pode já ter dado o papel (o código vale uma vez). */
function Activate({ onActivated, onUncertain }: { onActivated: (r: TotpSetup) => void; onUncertain: () => void }) {
  const t = useTheme();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const submit = async () => {
    if (!code.trim()) return setMsg('Cole o código de ativação do log da API.');
    setBusy(true);
    setMsg(null);
    try {
      await inSession(api.admin.activate(code.trim()), onActivated);
    } catch (e) {
      setMsg(adminErrorMessage(e));
      if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) onUncertain();
    }
    setBusy(false);
  };

  return (
    <>
      <T variant="caption">
        Este servidor ainda não tem desenvolvedor. A API escreveu no log um código de ativação de uso único, no formato XXXX-XXXX-XXXX-XXXX.
        Digite o código para esta conta virar desenvolvedora.
      </T>
      <Field
        value={code}
        onChangeText={setCode}
        placeholder="XXXX-XXXX-XXXX-XXXX"
        autoCapitalize="characters"
        autoComplete="off"
        importantForAutofill="no"
        maxLength={64}
        accessibilityLabel="Código de ativação"
      />
      <Button label="Ativar" icon="shield-key-outline" loading={busy} onPress={() => void submit()} />
      {msg ? (
        <T variant="caption" color={t.danger}>
          {msg}
        </T>
      ) : null}
    </>
  );
}

function NoRole({ userId }: { userId: string }) {
  const t = useTheme();
  return (
    <>
      <T variant="caption">
        Esta conta não tem o papel de desenvolvedor neste servidor. Para receber, peça a um desenvolvedor que dê o papel ao id abaixo, na área de
        desenvolvedor do aparelho dele.
      </T>
      <T variant="caption" selectable color={t.text} style={styles.mono}>
        {userId}
      </T>
    </>
  );
}

function TotpEnroll({
  setup,
  setSetup,
  onConfirmed,
  onStale,
}: {
  setup: TotpSetup | null;
  setSetup: (s: TotpSetup) => void;
  onConfirmed: () => void;
  onStale: () => void;
}) {
  const t = useTheme();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'setup' | 'confirm' | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const fail = (e: unknown) => {
    setMsg(adminErrorMessage(e));
    if (staleAfter(e)) onStale();
  };

  const newSeed = async () => {
    setBusy('setup');
    setMsg(null);
    setCode('');
    try {
      await inSession(api.admin.totpSetup(), setSetup);
    } catch (e) {
      fail(e);
    }
    setBusy(null);
  };

  const confirm = async () => {
    const totp = totpInput(code);
    if (!totp) return setMsg('Digite o código de 6 dígitos que o autenticador mostra.');
    setBusy('confirm');
    setMsg(null);
    try {
      await inSession(api.admin.totpConfirm(totp), onConfirmed);
    } catch (e) {
      setCode('');
      fail(e);
    }
    setBusy(null);
  };

  const openAuthenticator = async () => {
    if (!setup) return;
    try {
      await Linking.openURL(setup.otpauthUrl);
    } catch {
      setMsg('Nenhum app autenticador abriu o link. Use o QR em outro aparelho ou digite a semente.');
    }
  };

  const error = msg ? (
    <T variant="caption" color={t.danger}>
      {msg}
    </T>
  ) : null;

  if (!setup) {
    return (
      <>
        <T variant="caption">
          Esta conta tem o papel de desenvolvedor, mas falta cadastrar o autenticador. Até confirmar, ela não muda nenhum limite nem papel.
        </T>
        <T variant="caption">Mostrar o QR gera uma semente nova. Um QR anterior que você cadastrou e não confirmou deixa de valer.</T>
        <Button label="Mostrar QR do autenticador" icon="qrcode" loading={busy === 'setup'} onPress={() => void newSeed()} />
        {error}
      </>
    );
  }

  return (
    <>
      <T variant="caption">
        Cadastre num autenticador (Google Authenticator, 1Password, Aegis e outros) e digite o código de 6 dígitos para confirmar. Toda mudança de
        limite ou de papel vai pedir um código.
      </T>
      <QrCode value={setup.otpauthUrl} label="QR do autenticador" />
      {Platform.OS !== 'web' ? (
        <Button label="Abrir no app autenticador" kind="secondary" icon="open-in-app" onPress={() => void openAuthenticator()} />
      ) : null}
      <T variant="caption">Semente, para digitar à mão{Platform.OS === 'web' ? '' : ' (toque e segure para copiar)'}:</T>
      <T selectable color={t.text} style={[styles.mono, { textAlign: 'center' }]}>
        {grouped(setup.secret)}
      </T>
      <Field
        value={code}
        onChangeText={setCode}
        placeholder="000000"
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={7}
        accessibilityLabel="Código do autenticador"
      />
      <Button label="Confirmar autenticador" icon="check" loading={busy === 'confirm'} disabled={busy === 'setup'} onPress={() => void confirm()} />
      <Button label="Gerar outro QR" kind="secondary" icon="refresh" loading={busy === 'setup'} disabled={busy === 'confirm'} onPress={() => void newSeed()} />
      {error}
    </>
  );
}

type Section = 'settings' | 'log' | 'developers';

/** Ação que espera o código do autenticador: aparece no item que a pediu. */
type Pending = { id: string; label: string; run: (totp: string) => Promise<void> };

function TotpPrompt({ pending, onDone }: { pending: Pending; onDone: (error: unknown) => void }) {
  const t = useTheme();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const submit = async () => {
    const totp = totpInput(code);
    if (!totp) return setMsg('Digite o código de 6 dígitos do autenticador.');
    setBusy(true);
    let error: unknown = null;
    try {
      await pending.run(totp);
    } catch (e) {
      error = e;
    }
    setBusy(false);
    onDone(error);
  };

  return (
    <View style={[styles.prompt, { borderColor: t.border }]}>
      <T variant="caption">{pending.label}. Digite o código do autenticador; cada código vale uma vez.</T>
      <Field
        value={code}
        onChangeText={setCode}
        placeholder="000000"
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={7}
        autoFocus
        accessibilityLabel="Código do autenticador"
      />
      <View style={styles.rowButtons}>
        <Button label="Confirmar" icon="check" loading={busy} onPress={() => void submit()} style={{ flex: 1 }} />
        <Button label="Cancelar" kind="secondary" disabled={busy} onPress={() => onDone('cancel')} style={{ flex: 1 }} />
      </View>
      {msg ? (
        <T variant="caption" color={t.danger}>
          {msg}
        </T>
      ) : null}
    </View>
  );
}

function Ready({ me, onStale }: { me: AdminMe; onStale: () => void }) {
  const t = useTheme();
  const [settings, setSettings] = useState<AdminSetting[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [log, setLog] = useState<AdminLogEntry[] | null>(null);
  const [logMore, setLogMore] = useState(false);
  const [logBusy, setLogBusy] = useState(false);
  const [developers, setDevelopers] = useState<AdminDeveloper[] | null>(null);
  // Erro de leitura por seção, com nova tentativa só da seção afetada.
  const [loadError, setLoadError] = useState<Record<Section, string | null>>({ settings: null, log: null, developers: null });
  // Uma leitura vale só se nenhuma leitura ou gravação mais nova da mesma lista começou depois dela.
  const logGen = useRef(0);
  const devGen = useRef(0);
  const [newDev, setNewDev] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  // Mensagem por seção, para aparecer perto do que a causou.
  const [msg, setMsg] = useState<{ at: Section; text: string; error: boolean } | null>(null);

  const say = (at: Section, text: string, error = false) => setMsg({ at, text, error });
  const fail = (at: Section, e: unknown) => {
    say(at, adminErrorMessage(e), true);
    if (staleAfter(e)) onStale();
  };
  const loadFailed = (at: Section, e: unknown) => {
    setLoadError((l) => ({ ...l, [at]: adminErrorMessage(e) }));
    if (staleAfter(e)) onStale();
  };
  const loaded = (at: Section) => setLoadError((l) => ({ ...l, [at]: null }));

  const loadSettings = async () => {
    loaded('settings');
    try {
      setSettings((await api.admin.settings()).settings);
    } catch (e) {
      loadFailed('settings', e);
    }
  };
  /** `more`: a página seguinte da lista mostrada. Se a lista foi relida no meio, a página antiga sai. */
  const loadLog = async (more = false) => {
    const g = more ? logGen.current : ++logGen.current;
    const before = more ? log?.at(-1)?.id : undefined;
    loaded('log');
    setLogBusy(true);
    try {
      const { entries } = await api.admin.log(before);
      if (g !== logGen.current) return;
      setLog((prev) => (more && prev ? [...prev, ...entries] : entries));
      setLogMore(entries.length === ADMIN_LOG_PAGE);
    } catch (e) {
      if (g === logGen.current) loadFailed('log', e);
    } finally {
      if (g === logGen.current) setLogBusy(false);
    }
  };
  const loadDevelopers = async () => {
    const g = ++devGen.current;
    loaded('developers');
    try {
      const { developers: list } = await api.admin.developers();
      if (g === devGen.current) setDevelopers(list);
    } catch (e) {
      if (g === devGen.current) loadFailed('developers', e);
    }
  };

  useEffect(() => {
    void loadSettings();
    void loadLog();
    void loadDevelopers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Arma a ação; a mensagem antiga da seção some. */
  const ask = (p: Pending, at: 'settings' | 'developers') => {
    setMsg((m) => (m?.at === at ? null : m));
    setPending(p);
  };
  const finish = (at: 'settings' | 'developers', ok: string) => (error: unknown) => {
    setPending(null);
    if (error === 'cancel') return;
    if (error) return fail(at, error);
    say(at, ok);
    void loadLog();
  };

  const saveSetting = (s: AdminSetting) => {
    const parsed = settingInput(drafts[s.key] ?? '', s);
    if ('error' in parsed) return say('settings', `${s.label}: ${parsed.error}`, true);
    ask(
      {
        id: `setting:${s.key}`,
        label: `Mudar para ${parsed.value} ${s.unit}`,
        run: async (totp) => {
          const { setting } = await api.admin.setSetting(s.key, parsed.value, totp);
          setSettings((list) => list?.map((x) => (x.key === s.key ? setting : x)) ?? null);
          setDrafts((d) => ({ ...d, [s.key]: '' }));
        },
      },
      'settings',
    );
  };
  const resetSetting = (s: AdminSetting) =>
    ask(
      {
        id: `setting:${s.key}`,
        label: `Voltar ao padrão (${s.default} ${s.unit})`,
        run: async (totp) => {
          const { setting } = await api.admin.setSetting(s.key, null, totp);
          setSettings((list) => list?.map((x) => (x.key === s.key ? setting : x)) ?? null);
        },
      },
      'settings',
    );

  const changeRole = (userId: string, developer: boolean) =>
    ask(
      {
        id: developer ? 'developer:new' : `developer:${userId}`,
        label: developer ? `Dar o papel à conta ${shortId(userId)}` : userId === me.userId ? 'Tirar o seu próprio papel' : `Tirar o papel da conta ${shortId(userId)}`,
        run: async (totp) => {
          const { developers: list } = await api.admin.setDeveloper(userId, developer, totp);
          // A resposta da gravação é mais nova que qualquer leitura em andamento.
          devGen.current++;
          setDevelopers(list);
          if (developer) setNewDev('');
          // Sem o próprio papel, a área volta para a etapa de quem não é desenvolvedor.
          if (!developer && userId === me.userId) onStale();
        },
      },
      'developers',
    );

  const grant = () => {
    const id = accountIdInput(newDev);
    if (!id) return say('developers', 'Cole o id completo da conta, no formato xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.', true);
    if (developers?.some((d) => d.userId === id)) return say('developers', 'Esta conta já é desenvolvedora.', true);
    changeRole(id, true);
  };

  const prompt = (id: string, at: 'settings' | 'developers', ok: string) =>
    pending?.id === id ? <TotpPrompt key={id} pending={pending} onDone={finish(at, ok)} /> : null;
  const message = (at: 'settings' | 'log' | 'developers') =>
    msg?.at === at ? (
      <T variant="caption" color={msg.error ? t.danger : t.success}>
        {msg.text}
      </T>
    ) : null;
  /** Erro de leitura da seção com nova tentativa; sem erro e sem dados, "Carregando…". */
  const retry = (at: Section, load: () => Promise<void>, empty: boolean) =>
    loadError[at] ? (
      <>
        <T variant="caption" color={t.danger}>
          {loadError[at]}
        </T>
        <Button label="Tentar de novo" kind="secondary" icon="refresh" onPress={() => void load()} />
      </>
    ) : empty ? (
      <T variant="caption">Carregando…</T>
    ) : null;
  const labels = Object.fromEntries((settings ?? []).map((s) => [s.key, s.label]));

  return (
    <>
      <Card style={{ gap: 12 }}>
        <T variant="title">Limites do servidor</T>
        <T variant="caption">Valem na próxima requisição, sem reiniciar a API. Os limites mínimo e máximo são fixos no código.</T>
        {retry('settings', loadSettings, settings === null)}
        {settings?.map((s) => (
          <View key={s.key} style={[styles.item, { borderColor: t.border }]}>
            <View style={styles.itemHead}>
              <T style={{ flex: 1 }}>{s.label}</T>
              <Chip label={s.overridden ? 'Alterado' : 'Padrão'} tone={s.overridden ? 'warning' : 'neutral'} />
            </View>
            <T variant="title">
              {s.value} {s.unit}
            </T>
            <T variant="caption">
              Padrão: {s.default} {s.unit}
              {s.env ? ` (env ${s.env})` : ' (fixo no código)'} · de {s.min} a {s.max}
              {s.updatedAt ? ` · alterado em ${when(s.updatedAt)}` : ''}
            </T>
            <View style={styles.rowButtons}>
              <Field
                value={drafts[s.key] ?? ''}
                onChangeText={(v) => setDrafts((d) => ({ ...d, [s.key]: v }))}
                placeholder={String(s.value)}
                keyboardType="number-pad"
                maxLength={6}
                accessibilityLabel={`Novo valor: ${s.label}`}
                style={{ flex: 1 }}
              />
              <Button label="Salvar" icon="content-save-outline" disabled={pending !== null} onPress={() => saveSetting(s)} />
            </View>
            {s.overridden ? (
              <Button label="Voltar ao padrão" kind="secondary" icon="restore" disabled={pending !== null} onPress={() => resetSetting(s)} />
            ) : null}
            {prompt(`setting:${s.key}`, 'settings', 'Limite salvo. Vale a partir da próxima requisição.')}
          </View>
        ))}
        {message('settings')}
      </Card>

      <Card style={{ gap: 12 }}>
        <T variant="title">Desenvolvedores</T>
        {retry('developers', loadDevelopers, developers === null)}
        {developers?.map((d) => (
          <View key={d.userId} style={[styles.item, { borderColor: t.border }]}>
            <T selectable style={styles.mono}>
              {d.userId}
              {d.userId === me.userId ? ' (você)' : ''}
            </T>
            <T variant="caption">
              Desde {when(d.since)}
              {d.grantedBy ? ` · papel dado por ${shortId(d.grantedBy)}` : ' · ativação pelo código do log'}
              {d.totp ? '' : ' · autenticador pendente'}
            </T>
            {developers.length > 1 ? (
              <Button label="Tirar papel" kind="secondary" icon="account-remove-outline" disabled={pending !== null} onPress={() => changeRole(d.userId, false)} />
            ) : null}
            {prompt(`developer:${d.userId}`, 'developers', 'Papel tirado.')}
          </View>
        ))}
        {developers?.length === 1 ? <T variant="caption">A API não tira o papel do último desenvolvedor.</T> : null}
        <T variant="caption">Para dar o papel, cole o id da conta. Ele aparece na área de desenvolvedor do outro aparelho.</T>
        <Field
          value={newDev}
          onChangeText={setNewDev}
          placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
          autoCapitalize="none"
          maxLength={64}
          accessibilityLabel="Id da conta que recebe o papel"
        />
        <Button label="Dar papel de desenvolvedor" kind="secondary" icon="account-plus-outline" disabled={pending !== null} onPress={grant} />
        {prompt('developer:new', 'developers', 'Papel dado. A conta cadastra o próprio autenticador antes de mudar qualquer coisa.')}
        {message('developers')}
      </Card>

      <Card style={{ gap: 10 }}>
        <T variant="title">Registro de mudanças</T>
        {retry('log', () => loadLog(), log === null)}
        {log?.length === 0 ? <T variant="caption">Nenhuma mudança registrada.</T> : null}
        {log?.map((e) => {
          const line = logLine(e, labels);
          return (
            <View key={e.id}>
              <T>{line.title}</T>
              <T variant="caption">
                {when(e.at)} · {line.detail}
              </T>
            </View>
          );
        })}
        {logMore ? <Button label="Carregar mais" kind="secondary" icon="chevron-down" loading={logBusy} onPress={() => void loadLog(true)} /> : null}
        {message('log')}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  mono: { fontFamily: 'monospace' },
  item: { gap: 8, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  itemHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowButtons: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  prompt: { gap: 8, borderWidth: 1, borderRadius: 14, padding: 12 },
});
