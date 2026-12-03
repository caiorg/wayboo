import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { UpdateDetails } from '@/components/AboutCard';
import { AdminPanel } from '@/components/AdminPanel';
import { Button, Card, Chip, Field, T } from '@/components/ui';
import { aiKeyInBrowser, clearAi, hasAiKey, saveAi } from '@/lib/aiKey';
import { api } from '@/lib/api';
import { AI_PROVIDERS, DEFAULT_API_URL, normalizeApiUrl, useSettings, type AiProviderId } from '@/lib/store';
import { useTheme } from '@/lib/theme';

/** `model`: sugestão inicial; vazio quando não há um padrão certo e o usuário escolhe. `of` e `to`: o nome com artigo. */
const AI_INFO: Record<AiProviderId, { label: string; of: string; to: string; model: string; modelHint: string; keyHint: string }> = {
  anthropic: { label: 'Anthropic', of: 'da Anthropic', to: 'à Anthropic', model: 'claude-opus-5-5', modelHint: 'claude-opus-5-5', keyHint: 'sk-ant-…' },
  openai: { label: 'OpenAI', of: 'da OpenAI', to: 'à OpenAI', model: '', modelHint: 'ex.: gpt-4o-mini', keyHint: 'sk-…' },
  openrouter: { label: 'OpenRouter', of: 'do OpenRouter', to: 'ao OpenRouter', model: '', modelHint: 'ex.: openai/gpt-4o-mini', keyHint: 'sk-or-v1-…' },
};

/**
 * Área de desenvolvedor (#225): ajustes locais para quem desenvolve, abertos a quem ligou o modo com 7 toques na versão,
 * e os limites do servidor, só para contas com o papel (`AdminPanel`).
 */
export default function DeveloperScreen() {
  const t = useTheme();
  const s = useSettings();
  const [url, setUrl] = useState(s.apiUrl);
  // Id que o servidor atual usa; antes do primeiro registro, o UUID local que ele vai adotar.
  const userId = s.credentials[normalizeApiUrl(s.apiUrl)]?.userId ?? s.userId;
  const [status, setStatus] = useState<string | null>(null);
  // IA: `aiProvider` null é a IA do servidor. A chave digitada só vive neste estado até salvar; a salva nunca volta à tela.
  const [aiProvider, setAiProvider] = useState<AiProviderId | null>(s.ai?.provider ?? null);
  const [aiModel, setAiModel] = useState(s.ai?.model ?? '');
  const [aiKeyDraft, setAiKeyDraft] = useState('');
  const [aiKeySaved, setAiKeySaved] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMsg, setAiMsg] = useState<string | null>(null);
  // Provedores que o servidor aceita com chave própria; null antes do teste de conexão.
  const [serverByok, setServerByok] = useState<string[] | null>(null);
  // Só o teste mais recente mostra resultado: um teste antigo que termina depois falaria de outro servidor.
  const testGen = useRef(0);
  // A chave salva só vale para o provedor em que foi salva.
  const keyKept = aiKeySaved && aiProvider !== null && s.ai?.provider === aiProvider;

  const pickAiProvider = (p: AiProviderId | null) => {
    setAiProvider(p);
    setAiModel(p && p === s.ai?.provider ? s.ai.model : p ? AI_INFO[p].model : '');
    setAiKeyDraft('');
    setAiMsg(null);
  };

  const saveAiChoice = async () => {
    setAiBusy(true);
    try {
      if (!aiProvider) {
        await clearAi();
        setAiKeySaved(false);
        setAiMsg('O copiloto usa a IA do servidor. A chave saiu deste aparelho.');
      } else {
        const typed = aiKeyDraft.trim();
        if (!typed && !keyKept) throw new Error(`Cole a chave ${AI_INFO[aiProvider].of}.`);
        await saveAi({ provider: aiProvider, model: aiModel }, typed || null);
        setAiKeyDraft('');
        setAiKeySaved(true);
        setAiMsg(`Chave salva neste aparelho. O copiloto usa ${AI_INFO[aiProvider].label} (${aiModel.trim()}).`);
      }
    } catch (e) {
      setAiMsg(e instanceof Error ? e.message : 'Não foi possível salvar.');
    }
    setAiBusy(false);
  };

  const removeAiKey = async () => {
    setAiBusy(true);
    try {
      await clearAi();
      setAiKeySaved(false);
      setAiProvider(null);
      setAiModel('');
      setAiMsg('Chave removida deste aparelho. O copiloto usa a IA do servidor.');
    } catch {
      setAiMsg('Não foi possível apagar a chave deste aparelho. Tente de novo.');
    }
    setAiBusy(false);
  };

  // Ajustes > Privacidade e Aparelhos recarregam sozinhos quando a URL muda.
  const test = async () => {
    // Campo vazio volta à URL padrão desta abertura.
    const nextUrl = normalizeApiUrl(url) || normalizeApiUrl(DEFAULT_API_URL);
    setUrl(nextUrl);
    s.set({ apiUrl: nextUrl });
    const g = ++testGen.current;
    // Os provedores aceitos eram do servidor anterior; só a resposta deste servidor os preenche.
    setServerByok(null);
    setStatus('Testando…');
    try {
      const h = await api.health();
      if (g !== testGen.current) return;
      setServerByok(h.byok ?? []);
      const ai = h.ai ? `IA: ${h.ai.provider} (${h.ai.model}).` : 'IA desativada: o copiloto usa regras.';
      setStatus(`Conectado. ${ai} ${h.map ? 'Mapa do próprio servidor.' : 'Mapa público (OpenFreeMap).'}`);
    } catch (e) {
      if (g === testGen.current) setStatus(e instanceof Error ? e.message : 'Falha');
    }
  };

  useEffect(() => {
    hasAiKey()
      .then(setAiKeySaved)
      .catch(() => setAiKeySaved(false));
    void test();
    // Testa a conexão uma vez ao abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sai antes de desligar: com o modo desligado, esta tela redireciona sozinha.
  const turnOff = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/settings');
    s.set({ devMode: false });
  };

  // Aberta pela URL na web sem o modo ligado: volta para Ajustes.
  if (!s.devMode) return <Redirect href="/settings" />;

  return (
    <ScrollView style={{ backgroundColor: t.bg }} contentContainerStyle={styles.content}>
      <Card style={{ gap: 10 }}>
        <T variant="title">Modo desenvolvedor</T>
        <T variant="caption">
          Os ajustes desta tela valem só neste aparelho. Os limites do servidor aparecem só para contas com o papel de desenvolvedor.
        </T>
        <Button label="Desligar modo desenvolvedor" kind="secondary" icon="code-tags" onPress={turnOff} />
      </Card>

      <Card style={{ gap: 10 }}>
        <T variant="title">Servidor</T>
        <Field
          value={url}
          onChangeText={setUrl}
          autoCapitalize="none"
          keyboardType="url"
          placeholder={DEFAULT_API_URL}
          accessibilityLabel="URL da API"
        />
        <Button label="Salvar e testar" kind="secondary" icon="lan-connect" onPress={() => void test()} />
        {status ? <T variant="caption">{status}</T> : null}
      </Card>

      <Card style={{ gap: 10 }}>
        <T variant="title">IA do copiloto</T>
        <View style={styles.chips}>
          <Chip label="Do servidor" selected={aiProvider === null} onPress={() => pickAiProvider(null)} />
          {AI_PROVIDERS.map((p) => (
            <Chip key={p} label={AI_INFO[p].label} selected={aiProvider === p} onPress={() => pickAiProvider(p)} />
          ))}
        </View>
        {aiProvider ? (
          <>
            <Field value={aiModel} onChangeText={setAiModel} placeholder={AI_INFO[aiProvider].modelHint} autoCapitalize="none" accessibilityLabel="Modelo de IA" />
            <Field
              value={aiKeyDraft}
              onChangeText={setAiKeyDraft}
              placeholder={keyKept ? 'Chave salva. Cole outra para trocar.' : `Chave (${AI_INFO[aiProvider].keyHint})`}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="off"
              importantForAutofill="no"
              accessibilityLabel="Chave de IA"
            />
            <T variant="caption">
              A chave fica só neste aparelho. O app a manda ao servidor acima, por HTTPS, apenas nas chamadas de IA. O servidor a repassa{' '}
              {AI_INFO[aiProvider].to} e não a guarda nem registra em log.
            </T>
            {aiKeyInBrowser() ? (
              <T variant="caption" color={t.warning}>
                No navegador não há cofre de chaves: a chave fica no armazenamento local deste site, e quem usar este navegador consegue lê-la.
              </T>
            ) : null}
            {serverByok && !serverByok.includes(aiProvider) ? (
              <T variant="caption" color={t.danger}>
                Este servidor não aceita chave própria {AI_INFO[aiProvider].of}. Atualize a API ou use a IA do servidor.
              </T>
            ) : null}
          </>
        ) : (
          <T variant="caption">O copiloto usa a IA configurada no servidor. Sem IA no servidor, ele segue por regras.</T>
        )}
        <Button label="Salvar IA" kind="secondary" icon="key-variant" loading={aiBusy} onPress={() => void saveAiChoice()} />
        {aiKeySaved ? (
          <Button label="Remover chave deste aparelho" kind="danger" icon="key-remove" disabled={aiBusy} onPress={() => void removeAiKey()} />
        ) : null}
        {aiMsg ? <T variant="caption">{aiMsg}</T> : null}
      </Card>

      <UpdateDetails />

      <Card style={{ gap: 8 }}>
        <T variant="title">Identificador deste aparelho</T>
        <T variant="caption" selectable style={styles.mono} color={t.text}>
          {userId}
        </T>
        <T variant="caption">
          Seu histórico de aprendizado fica associado a este id no servidor. Para ver o aprendizado sem dirigir, gere viagens de demonstração:
        </T>
        <T variant="caption" selectable style={styles.mono} color={t.learn}>
          bun run seed --user {userId}
        </T>
      </Card>

      <AdminPanel />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mono: { fontFamily: 'monospace' },
});
