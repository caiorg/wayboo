import { haversine, LIVE_WINDOW_MS, type Brief, type Coord, type LatLon, type PlanResponse, type RoadAlert, type StopSuggestion, type Suggestion } from '@wayboo/core';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MapView } from '@/components/map/MapView';
import { freshSlowSpots, type CameraCommand, type MapData } from '@/components/map/mapData';
import { NavBanner, NavBottomBar } from '@/components/NavHud';
import { AlertSheet, ArrivalCard, ReportSheet, SuggestionCard } from '@/components/Panels';
import { RouteSheet } from '@/components/RouteSheet';
import { SearchPanel } from '@/components/SearchPanel';
import { Card, IconButton, T } from '@/components/ui';
import { fitWithPinned, useScreenReader } from '@/lib/a11y';
import { alertsBox, alertsByIds, alertsInOrder, groupOf, mergeAlerts, nearbyAlertIds, upsertAlerts } from '@/lib/alertGroups';
import { AiKeyError, api, ApiError, RegistrationLimitError, type GeocodeResult } from '@/lib/api';
import { checkReportAccuracy } from '@/lib/gpsAccuracy';
import { startLocation, useLocationStore } from '@/lib/location';
import { dismissSession, resumeNavigation, startNavigation, stopNavigation, toggleMute, useNavSession } from '@/lib/navigation';
import { useSettings } from '@/lib/store';
import { ALERT_LABELS, useTheme } from '@/lib/theme';

const SAO_PAULO: [number, number] = [-46.6333, -23.5505];
const SIDE_PANEL_LEFT = 12;
const SIDE_PANEL_WIDTH = 440;
/** Coluna dos botões redondos da direita (48 pt a 12 ou 16 pt da borda), com folga. */
const BUTTON_COLUMN = 72;
/** Topo da coluna (abaixo da busca), tamanho dos botões, espaço entre eles e folga do `hitSlop` e da sombra. */
const FAB_TOP = 84;
const FAB_SIZE = 48;
const FAB_GAP = 10;
const FAB_MARGIN = 6;

export default function MapScreen() {
  const t = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const wide = width >= 900;

  const fix = useLocationStore((s) => s.fix);
  const locError = useLocationStore((s) => s.error);
  const session = useNavSession();
  const avoidTolls = useSettings((s) => s.avoidTolls);
  const avoidHighways = useSettings((s) => s.avoidHighways);
  const userId = useSettings((s) => s.userId);

  const [plan, setPlan] = useState<PlanResponse | null>(null);
  const [selected, setSelected] = useState(0);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [stops, setStops] = useState<StopSuggestion[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [nearbyAlerts, setNearbyAlerts] = useState<RoadAlert[]>([]);
  /**
   * Alertas da folha de detalhes, enquanto ela está aberta: o grupo do marcador tocado ou, com `nearby`,
   * os pontos mais perto na hora em que o botão "Alertas por perto" foi tocado, nessa ordem.
   */
  const [selectedAlerts, setSelectedAlerts] = useState<{ ids: string[]; nearby: boolean } | null>(null);
  /** Cópias mais novas que as das fontes: respostas de voto e recargas pontuais. Entram em `mergeAlerts` como correções. */
  const [freshAlerts, setFreshAlerts] = useState<RoadAlert[]>([]);
  /** Alertas que o servidor disse não existirem mais: 404 ao votar ou ausentes numa recarga pontual. */
  const [goneAlerts, setGoneAlerts] = useState<ReadonlySet<string>>(new Set());
  /** Votos a caminho do servidor, com a direção, para o spinner ir no botão tocado. */
  const [voting, setVoting] = useState<ReadonlyMap<string, 'up' | 'down'>>(new Map());
  const [camera, setCamera] = useState<(CameraCommand & { nonce: number }) | null>(null);
  const [follow, setFollow] = useState(true);
  const nonce = useRef(0);
  const userPicked = useRef(false);
  const lastHeading = useRef(0);
  const mapCenter = useRef<[number, number]>(SAO_PAULO);
  /** Marcador tocado que espera a folha de alertas medir a altura para ser mostrado acima dela. */
  const revealAt = useRef<Coord | null>(null);

  const command = useCallback((c: CameraCommand) => setCamera({ ...c, nonce: ++nonce.current }), []);
  const notify = useCallback((text: string) => {
    setToast(text);
    // iOS e Android não anunciam o toast sozinhos; na web, o `role="alert"` dele já anuncia.
    if (Platform.OS !== 'web') AccessibilityInfo.announceForAccessibility(text);
    setTimeout(() => setToast((cur) => (cur === text ? null : cur)), 4500);
  }, []);
  // Sugestões e alertas falham em silêncio, mas costumam ser as chamadas que registram o aparelho.
  // O 429 do registro aparece uma vez por bloqueio, não a cada recarga dos alertas.
  const shownLimit = useRef(0);
  const backgroundError = useCallback(
    (e: unknown) => {
      if (!(e instanceof RegistrationLimitError) || e.retryAt === shownLimit.current) return;
      shownLimit.current = e.retryAt;
      notify(e.message);
    },
    [notify],
  );

  const here: LatLon | null = fix ? { lat: fix.lat, lon: fix.lon } : null;
  const hereKey = here ? `${here.lat.toFixed(3)},${here.lon.toFixed(3)}` : null;

  useEffect(() => {
    void startLocation();
    // O sistema pode ter fechado o app no meio de uma viagem: volta para a rota gravada, mesmo sem rede.
    void resumeNavigation();
  }, []);

  const centered = useRef(false);
  useEffect(() => {
    if (fix && !centered.current) {
      centered.current = true;
      mapCenter.current = [fix.lon, fix.lat];
      command({ type: 'center', center: [fix.lon, fix.lat], zoom: 15 });
    }
  }, [fix, command]);

  // Sugestões de rotina (ex.: "indo para o trabalho?") quando o app abre parado num lugar conhecido.
  const lastSuggestion = useRef(0);
  useEffect(() => {
    if (!hereKey || plan || session.status !== 'idle') return;
    if (Date.now() - lastSuggestion.current < 5 * 60_000) return;
    lastSuggestion.current = Date.now();
    const [lat, lon] = hereKey.split(',').map(Number) as [number, number];
    api
      .suggestions({ lat, lon })
      .then((r) => setSuggestions(r.suggestions))
      .catch((e) => {
        setSuggestions([]);
        backgroundError(e);
      });
  }, [hereKey, plan, session.status, backgroundError]);

  /**
   * Busca de novo os alertas de `list` numa caixa que cobre todos, sem depender da localização
   * (planos feitos sem GPS também), e guarda as cópias novas como correções. Alerta da lista que não
   * volta expirou; com 500 resultados (o limite da API), a ausência não prova nada.
   */
  const refreshAlerts = useCallback(
    async (list: RoadAlert[]) => {
      const box = alertsBox(list);
      if (!box) return;
      const who = useSettings.getState().userId;
      try {
        const { alerts } = await api.alerts(box);
        if (useSettings.getState().userId !== who) return;
        const fresh = new Map(alerts.map((a) => [a.id, a]));
        setFreshAlerts((cur) => upsertAlerts(cur, alerts));
        if (alerts.length < 500) {
          const gone = list.filter((a) => !fresh.has(a.id)).map((a) => a.id);
          if (gone.length) setGoneAlerts((cur) => new Set([...cur, ...gone]));
        }
      } catch (e) {
        backgroundError(e);
      }
    },
    [backgroundError],
  );

  // Correções, alertas sumidos e os campos `mine`/`myVote` são da identidade que votou. Depois de
  // apagar os dados (`resetIdentity` nos Ajustes), a identidade nova descarta os dois primeiros,
  // recarrega a lista ao redor (efeito abaixo) e busca de novo os alertas dos planos abertos.
  useEffect(() => {
    setFreshAlerts([]);
    setGoneAlerts(new Set());
    setSelectedAlerts(null);
    void refreshAlerts([...(plan?.routes ?? []), ...(session.plan?.routes ?? [])].flatMap((r) => r.alerts));
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Alertas da comunidade ao redor, atualizados a cada minuto.
  useEffect(() => {
    if (!hereKey) return;
    const [lat, lon] = hereKey.split(',').map(Number) as [number, number];
    const load = () =>
      api
        .alerts({ minLat: lat - 0.06, minLon: lon - 0.06, maxLat: lat + 0.06, maxLon: lon + 0.06 })
        .then((r) => setNearbyAlerts(r.alerts))
        .catch(backgroundError);
    void load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [hereKey, backgroundError, userId]);

  const fitPlan = useCallback(
    (p: PlanResponse) => {
      const coords = p.routes.flatMap((r) => r.route.geometry);
      const lons = coords.map((c) => c[0]);
      const lats = coords.map((c) => c[1]);
      command({
        type: 'fit',
        bounds: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
        padding: wide
          ? { top: 80, bottom: 80, left: 470, right: 80 }
          : { top: insets.top + 90, bottom: Math.min(height * 0.55, 470), left: 40, right: 40 },
      });
    },
    [command, wide, insets.top, height],
  );

  const showPlan = useCallback(
    (p: PlanResponse, extra: { stops?: StopSuggestion[]; message?: string | null } = {}) => {
      setPlan(p);
      setSelectedAlerts(null);
      setSelected(p.recommendedIndex);
      setBrief(null);
      setStops(extra.stops ?? []);
      setMessage(extra.message ?? null);
      setSuggestions([]);
      userPicked.current = false;
      fitPlan(p);
      setBriefLoading(true);
      api
        .brief(p.planId)
        .then((b) => {
          setBrief(b);
          if (!userPicked.current) setSelected(b.recommendedIndex);
        })
        .catch((e: unknown) => {
          setBrief(null);
          // Chave própria ausente, sem HTTPS ou recusada: sem aviso, o briefing sumiria sem motivo.
          if (e instanceof AiKeyError) notify(e.message);
        })
        .finally(() => setBriefLoading(false));
    },
    [fitPlan, notify],
  );

  const origin = (): LatLon => {
    if (here) return here;
    notify('Sem GPS: usando o centro do mapa como origem.');
    return { lon: mapCenter.current[0], lat: mapCenter.current[1] };
  };

  const planTo = async (destination: LatLon, name?: string) => {
    setBusy(true);
    try {
      const p = await api.plan({
        origin: origin(),
        destination,
        destinationName: name,
        options: { avoidTolls, avoidHighways, avoidFerries: false },
      });
      showPlan(p);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Falha ao planejar');
    } finally {
      setBusy(false);
    }
  };

  const ask = async (text: string) => {
    setBusy(true);
    try {
      const r = await api.assistant(text, origin());
      if (r.plan) showPlan(r.plan, { stops: r.stops, message: r.message });
      else notify(r.message);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Copiloto indisponível');
    } finally {
      setBusy(false);
    }
  };

  const onPick = (r: GeocodeResult) => void planTo({ lat: r.lat, lon: r.lon }, r.name);

  const onLongPress = async (p: LatLon) => {
    if (session.status === 'navigating') return;
    const name = await api
      .reverse(p)
      .then((r) => r.result?.name)
      .catch(() => undefined);
    void planTo(p, name ?? 'Ponto no mapa');
  };

  const closePlan = () => {
    setPlan(null);
    setBrief(null);
    setStops([]);
    setMessage(null);
    if (here) command({ type: 'center', center: [here.lon, here.lat], zoom: 15 });
  };

  const start = (simulate: boolean) => {
    if (!plan) return;
    setFollow(true);
    void startNavigation(plan, selected, simulate);
  };

  // Com a simulação ativa, o ponto do reporte (`session.nav`) não vem do GPS e a precisão não conta.
  // `simulated` sozinho não basta: continua true depois de dispensar a sessão, quando o ponto volta a ser `here`.
  const reportAccuracy = checkReportAccuracy(session.nav && session.simulated ? null : fix?.accuracy);

  const report = async (type: RoadAlert['type']) => {
    setReporting(false);
    const p = session.nav ? { lat: session.nav.snapped[1], lon: session.nav.snapped[0] } : here;
    if (!p) return notify('Sem localização para reportar.');
    if (!reportAccuracy.ok) return notify(reportAccuracy.message);
    try {
      const a = await api.report(type, p);
      setNearbyAlerts((cur) => [a, ...cur.filter((x) => x.id !== a.id)]);
      notify(`${ALERT_LABELS[type]} reportado. Obrigado!`);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Falha ao reportar');
    }
  };

  const openReport = () => {
    setSelectedAlerts(null);
    setReporting(true);
  };

  // Marcadores do mapa não chegam ao leitor de tela. Este botão abre a mesma folha com os pontos mais perto.
  const openNearbyAlerts = () => {
    if (session.status === 'arrived') return;
    const from = here ?? { lon: mapCenter.current[0], lat: mapCenter.current[1] };
    const ids = nearbyAlertIds(mapData.alerts, from);
    if (!ids.length) return;
    setReporting(false);
    setSelectedAlerts({ ids, nearby: true });
    // A lista por perto não tem um marcador só para mostrar.
    revealAt.current = null;
    if (Platform.OS !== 'web') AccessibilityInfo.announceForAccessibility(ids.length === 1 ? '1 alerta por perto' : `${ids.length} alertas por perto`);
  };

  const vote = async (a: RoadAlert, up: boolean) => {
    setVoting((cur) => new Map(cur).set(a.id, up ? 'up' : 'down'));
    const voter = useSettings.getState().userId;
    try {
      const updated = await api.vote(a.id, up);
      // Os dados foram apagados durante a chamada: o voto é da identidade antiga.
      if (useSettings.getState().userId !== voter) return;
      setFreshAlerts((cur) => upsertAlerts(cur, [updated]));
      if (Date.parse(updated.expiresAt) <= Date.now()) notify('Alerta tirado do mapa. Obrigado!');
      else notify(up ? 'Confirmação registrada. Obrigado!' : 'Negação registrada. Obrigado!');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGoneAlerts((cur) => new Set(cur).add(a.id));
      // Já votou (em outro aparelho, ou a lista estava velha) ou é o autor: a cópia nova traz o estado certo.
      if (e instanceof ApiError && (e.status === 409 || e.status === 403)) void refreshAlerts([a]);
      notify(e instanceof Error ? e.message : 'Falha ao votar');
    } finally {
      setVoting((cur) => {
        const next = new Map(cur);
        next.delete(a.id);
        return next;
      });
    }
  };

  // Câmera acompanha o carro durante a navegação, até o usuário arrastar o mapa.
  // Com a folha de alertas aberta, o mapa fica no marcador tocado e volta ao carro quando ela fecha.
  const alertOpen = selectedAlerts !== null;
  useEffect(() => {
    if (session.status !== 'navigating' || !follow || alertOpen || !session.nav) return;
    if (fix?.heading != null && (fix.speed ?? 1) > 0.8) lastHeading.current = fix.heading;
    command({ type: 'follow', center: session.nav.snapped, bearing: lastHeading.current, zoom: 16.5, pitch: 55 });
  }, [session.nav, session.status, follow, alertOpen, fix, command]);

  const navigating = session.status === 'navigating';

  // A lentidão de agora some do mapa quando a janela do ao vivo vence, mesmo sem GPS nem recarga de alertas.
  // Cada disparo recalcula o prazo pelo relógio: se ele voltou e a janela ainda está aberta, reagenda.
  const [liveExpiry, setLiveExpiry] = useState(0);
  const liveExpiredFor = useRef<number | null>(null);
  const shownPlanAt = (navigating ? session.plan : plan)?.createdAt;
  useEffect(() => {
    if (shownPlanAt == null) return;
    const ms = shownPlanAt + LIVE_WINDOW_MS + 1 - Date.now();
    if (ms <= 0) {
      // Uma vez por plano: venceu entre o render e o efeito, ou o timer acabou de disparar.
      if (liveExpiredFor.current !== shownPlanAt) {
        liveExpiredFor.current = shownPlanAt;
        setLiveExpiry((n) => n + 1);
      }
      return;
    }
    const timer = setTimeout(() => setLiveExpiry((n) => n + 1), ms);
    return () => clearTimeout(timer);
  }, [shownPlanAt, liveExpiry]);

  const mapData: MapData = useMemo(() => {
    // O plano é uma foto do momento em que foi pedido; os alertas ao redor são recarregados a cada minuto.
    const alerts = (p: PlanResponse | null | undefined) =>
      mergeAlerts([(p?.routes ?? []).flatMap((r) => r.alerts), nearbyAlerts], goneAlerts, Date.now(), freshAlerts);
    if (navigating && session.route) {
      return {
        routes: [{ id: session.route.id, coords: session.trail?.remaining ?? session.route.geometry, selected: true }],
        traveled: session.trail?.traveled ?? [],
        alerts: alerts(session.plan),
        slowSpots: session.plan
          ? freshSlowSpots(session.plan.routes.find((r) => r.route.id === session.route?.id)?.slowSpots ?? [], session.plan.createdAt, Date.now())
          : [],
        destination: session.plan?.destination ?? null,
        stops: session.stops.filter((x) => !x.visited),
        puck: session.nav ? { lat: session.nav.snapped[1], lon: session.nav.snapped[0], heading: lastHeading.current } : null,
      };
    }
    return {
      routes: plan ? plan.routes.map((r, i) => ({ id: r.route.id, coords: r.route.geometry, selected: i === selected })) : [],
      alerts: alerts(plan),
      slowSpots: plan ? freshSlowSpots(plan.routes[selected]?.slowSpots ?? [], plan.createdAt, Date.now()) : [],
      destination: plan?.destination ?? null,
      stops,
      puck: here ? { ...here, heading: fix?.heading ?? null, accuracy: fix?.accuracy ?? null } : null,
    };
  }, [navigating, session.route, session.trail, session.plan, session.stops, session.nav, plan, selected, stops, nearbyAlerts, freshAlerts, goneAlerts, here?.lat, here?.lon, fix?.accuracy, liveExpiry]); // eslint-disable-line react-hooks/exhaustive-deps

  const sheetAlerts = useMemo(() => {
    if (!selectedAlerts) return [];
    // A ordem por distância fica congelada: linhas trocando de lugar durante a viagem atrapalham o voto.
    return selectedAlerts.nearby ? alertsInOrder(mapData.alerts, selectedAlerts.ids) : alertsByIds(mapData.alerts, selectedAlerts.ids);
  }, [selectedAlerts, mapData.alerts]);
  const sheetDistances = useMemo(
    () => (selectedAlerts?.nearby && here ? new Map(sheetAlerts.map((a) => [a.id, haversine([here.lon, here.lat], [a.lon, a.lat])])) : undefined),
    [selectedAlerts?.nearby, sheetAlerts, here?.lat, here?.lon], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Todos os alertas do ponto saíram do mapa (expiraram ou foram negados): fecha a folha.
  useEffect(() => {
    if (selectedAlerts && sheetAlerts.length === 0) setSelectedAlerts(null);
  }, [selectedAlerts, sheetAlerts.length]);
  /**
   * Põe o marcador tocado no meio da área que a folha de alertas e o topo deixam livres. Fora da navegação, só
   * quando a folha ou o topo o cobririam. Na navegação, sempre: a câmera saiu do carro e o marcador costuma ficar à frente dele.
   */
  const revealAlert = (point: Coord, sheet: number) =>
    command({
      type: 'reveal',
      point,
      inset: wide
        ? { top: insets.top + 10, bottom: 0, left: SIDE_PANEL_LEFT + SIDE_PANEL_WIDTH, right: BUTTON_COLUMN }
        : { top: insets.top + (navigating ? 150 : 80), bottom: sheet + insets.bottom + 10, left: 0, right: 0 },
      always: navigating,
    });
  const onSheetLayout = (e: LayoutChangeEvent) => {
    if (revealAt.current) revealAlert(revealAt.current, e.nativeEvent.layout.height);
    revealAt.current = null;
  };
  // A `key` do grupo recria a folha a cada marcador tocado: o `onLayout` sempre traz a altura da folha nova,
  // que muda com o número de alertas e as notas, mesmo trocando de marcador com a folha aberta.
  const alertSheet =
    sheetAlerts.length > 0 ? (
      <View key={selectedAlerts ? `${selectedAlerts.nearby}:${selectedAlerts.ids.join()}` : undefined} onLayout={onSheetLayout}>
        <AlertSheet
          alerts={sheetAlerts}
          title={selectedAlerts?.nearby ? 'Alertas por perto' : undefined}
          distances={sheetDistances}
          pending={voting}
          onVote={(a, up) => void vote(a, up)}
          onClose={() => setSelectedAlerts(null)}
        />
      </View>
    ) : null;

  const panelStyle = wide ? [styles.sidePanel, { top: insets.top + 84 }] : [styles.bottomPanel, { paddingBottom: insets.bottom + 10 }];
  // A atribuição do mapa fica logo acima do painel de baixo, ou à direita do painel lateral, sem cobrir botões nem texto.
  const [bottomHeight, setBottomHeight] = useState(0);
  const onBottomLayout = useCallback((e: LayoutChangeEvent) => setBottomHeight(Math.ceil(e.nativeEvent.layout.height)), []);
  const sidePanel = wide && (!navigating || reporting || alertSheet !== null);
  const attributionInset = sidePanel
    ? { bottom: 0, left: SIDE_PANEL_LEFT + SIDE_PANEL_WIDTH, right: BUTTON_COLUMN }
    : { bottom: bottomHeight, left: 0, right: BUTTON_COLUMN };
  // No celular, o painel de baixo (folha de rotas, alertas, reporte) pode subir até a coluna da direita.
  // A coluna mostra só os botões que cabem inteiros acima dele, de cima para baixo. Os outros somem até o painel encolher.
  const fabRoom = height - bottomHeight - insets.top - FAB_TOP - FAB_MARGIN;
  const fabCount = wide ? Infinity : Math.max(0, Math.floor((fabRoom + FAB_GAP) / (FAB_SIZE + FAB_GAP)));
  const screenReader = useScreenReader();

  return (
    <View style={[styles.root, { backgroundColor: t.bg }]}>
      <MapView
        theme={t}
        data={mapData}
        camera={camera}
        initialCenter={SAO_PAULO}
        onLongPress={onLongPress}
        onUserPan={() => navigating && setFollow(false)}
        onCenterChange={(c) => {
          mapCenter.current = c;
        }}
        attributionInset={attributionInset}
        onAlertPress={(id) => {
          // Com o cartão de chegada aberto, a folha ficaria escondida e apareceria sozinha depois.
          if (session.status === 'arrived') return;
          const g = groupOf(mapData.alerts, id);
          if (!g) return;
          setReporting(false);
          setSelectedAlerts({ ids: g.alerts.map((a) => a.id), nearby: false });
          revealAt.current = [g.lon, g.lat];
        }}
      />

      {navigating ? (
        <>
          <NavBanner nav={session.nav} rerouting={session.rerouting} simulated={session.simulated} />
          {!follow ? (
            <View style={[styles.recenter, { bottom: insets.bottom + 110 }]}>
              <IconButton
                icon="crosshairs-gps"
                label="Recentralizar"
                onPress={() => {
                  // Com a folha de alertas aberta, o acompanhamento fica pausado; recentralizar fecha a folha.
                  setSelectedAlerts(null);
                  setFollow(true);
                }}
                active
              />
            </View>
          ) : null}
          {reporting ? (
            <View style={panelStyle} onLayout={onBottomLayout}>
              <ReportSheet accuracy={reportAccuracy} onReport={report} onClose={() => setReporting(false)} />
            </View>
          ) : alertSheet ? (
            <View style={panelStyle} onLayout={onBottomLayout}>
              {alertSheet}
            </View>
          ) : (
            <NavBottomBar
              nav={session.nav}
              muted={session.muted}
              onReport={openReport}
              onNearbyAlerts={mapData.alerts.length ? openNearbyAlerts : undefined}
              onMute={toggleMute}
              onStop={() => void stopNavigation()}
              onLayout={onBottomLayout}
            />
          )}
        </>
      ) : (
        <>
          {searchOpen ? (
            // Cobre o mapa, os botões e o painel de baixo: tocar fora fecha a busca. O leitor de tela usa a seta do campo.
            <Pressable style={styles.searchBackdrop} onPress={() => setSearchOpen(false)} accessible={false} focusable={false} />
          ) : null}
          <View style={[styles.top, { paddingTop: insets.top + 10 }, wide && { width: 440 }]} pointerEvents="box-none">
            <SearchPanel near={here} onPick={onPick} onAsk={(text) => void ask(text)} busy={busy} open={searchOpen} onOpenChange={setSearchOpen} />
          </View>

          <View style={[styles.fabs, { top: insets.top + FAB_TOP }]} pointerEvents="box-none">
            {fitWithPinned(
              [
                <IconButton key="learn" icon="brain" label="Aprendizado" onPress={() => router.push('/insights')} color={t.learn} />,
                <IconButton key="settings" icon="cog-outline" label="Ajustes" onPress={() => router.push('/settings')} />,
                <IconButton
                  key="locate"
                  icon="crosshairs-gps"
                  label="Minha localização"
                  onPress={() => (here ? command({ type: 'center', center: [here.lon, here.lat], zoom: 15 }) : void startLocation())}
                />,
                <IconButton key="report" icon="alert-plus" label="Reportar" onPress={openReport} color={t.warning} />,
              ],
              mapData.alerts.length ? <IconButton key="nearby" icon="map-marker-alert-outline" label="Alertas por perto" onPress={openNearbyAlerts} /> : null,
              fabCount,
              screenReader,
            )}
          </View>

          <View style={panelStyle} pointerEvents="box-none" onLayout={onBottomLayout}>
            {session.status === 'arrived' ? (
              <ArrivalCard
                result={session.result}
                onClose={() => {
                  dismissSession();
                  closePlan();
                }}
              />
            ) : reporting ? (
              <ReportSheet accuracy={reportAccuracy} onReport={report} onClose={() => setReporting(false)} />
            ) : alertSheet ? (
              alertSheet
            ) : plan ? (
              <RouteSheet
                plan={plan}
                selected={selected}
                onSelect={(i) => {
                  userPicked.current = true;
                  setSelected(i);
                }}
                brief={brief}
                briefLoading={briefLoading}
                stops={stops}
                message={message}
                onStart={start}
                onClose={closePlan}
              />
            ) : (
              <ScrollView style={{ maxHeight: height * 0.4 }} contentContainerStyle={{ gap: 10 }} pointerEvents="box-none">
                {locError ? (
                  <Card>
                    <T variant="caption" color={t.warning}>
                      {locError}
                    </T>
                  </Card>
                ) : null}
                {suggestions.map((s) => (
                  <SuggestionCard key={s.place.id} s={s} onGo={() => showPlan(s.plan)} />
                ))}
              </ScrollView>
            )}
          </View>
        </>
      )}

      {toast ? (
        <View role="alert" style={[styles.toast, { top: insets.top + (navigating ? 150 : 80) }]} pointerEvents="none">
          <Card style={{ paddingVertical: 10 }}>
            <T variant="caption" color={t.text}>
              {toast}
            </T>
          </Card>
        </View>
      ) : null}
      {session.error && navigating ? (
        <View style={[styles.toast, { top: insets.top + 200 }]} pointerEvents="none">
          <Card style={{ paddingVertical: 10 }}>
            <T variant="caption" color={t.warning}>
              {session.error}
            </T>
          </Card>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 12, zIndex: 10 },
  searchBackdrop: { ...StyleSheet.absoluteFill, zIndex: 9 },
  fabs: { position: 'absolute', right: 12, gap: FAB_GAP },
  bottomPanel: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 12 },
  sidePanel: { position: 'absolute', left: SIDE_PANEL_LEFT, width: SIDE_PANEL_WIDTH, maxHeight: '85%' },
  recenter: { position: 'absolute', right: 16 },
  toast: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
});
