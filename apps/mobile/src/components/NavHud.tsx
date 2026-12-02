import {
  formatDistancePtBR,
  formatDurationPtBR,
  maneuverIcon,
  upcomingLanes,
  type LaneIndication,
  type LaneView,
  type ManeuverIcon,
  type NavState,
} from '@wayboo/core';
import { StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/theme';
import { Card, Chip, Icon, IconButton, T, type IconName } from './ui';

const ICON: Record<ManeuverIcon, IconName> = {
  straight: 'arrow-up',
  right: 'arrow-right-top',
  left: 'arrow-left-top',
  'slight-right': 'arrow-top-right',
  'slight-left': 'arrow-top-left',
  'sharp-right': 'arrow-right-bottom',
  'sharp-left': 'arrow-left-bottom',
  uturn: 'arrow-u-left-top',
  roundabout: 'rotate-left',
  merge: 'call-merge',
  ferry: 'ferry',
  arrive: 'flag-checkered',
};

const LANE_ICON: Record<LaneIndication, IconName> = {
  uturn: 'arrow-u-left-top',
  'sharp-left': 'arrow-left-bottom',
  left: 'arrow-left-top',
  'slight-left': 'arrow-top-left',
  'merge-left': 'arrow-collapse-left',
  through: 'arrow-up',
  'merge-right': 'arrow-collapse-right',
  'slight-right': 'arrow-top-right',
  right: 'arrow-right-top',
  'sharp-right': 'arrow-right-bottom',
};

const LANE_LABEL: Record<LaneIndication, string> = {
  uturn: 'retorno',
  'sharp-left': 'esquerda fechada',
  left: 'esquerda',
  'slight-left': 'levemente à esquerda',
  'merge-left': 'convergência à esquerda',
  through: 'em frente',
  'merge-right': 'convergência à direita',
  'slight-right': 'levemente à direita',
  right: 'direita',
  'sharp-right': 'direita fechada',
};

function laneLabel(l: LaneView, i: number): string {
  const arrows = l.indications.length ? l.indications.map((d) => LANE_LABEL[d]).join(', ') : 'sem marcação';
  const state = l.state === 'active' ? ', recomendada' : l.state === 'valid' ? ', também serve' : '';
  return `Faixa ${i + 1}: ${arrows}${state}`;
}

/** Acima disso as faixas dividem a largura da tela em vez de ter largura fixa. */
const COMPACT_LANES = 6;

/**
 * Tamanho das setas para que todas caibam na faixa: a largura da tela, menos as margens da linha,
 * dividida entre as faixas e depois entre as setas de cada uma. Nunca passa do tamanho normal.
 */
function laneIconSize(screenWidth: number, laneCount: number, arrows: number, compact: boolean): number {
  const gap = compact ? 2 : 4;
  const row = screenWidth - 2 * 12 - 2 * 6 - gap * (laneCount - 1);
  const inner = row / laneCount - 2 * (compact ? 1 : 4) - 2 * 2;
  // Sem piso: num caso extremo as setas ficam pequenas, mas nunca cortadas.
  return Math.max(1, Math.min(arrows > 1 ? 18 : 22, Math.floor(inner / arrows)));
}

/** Faixas da próxima manobra. A faixa recomendada fica clara; as que também servem ficam contornadas. */
function LaneStrip({ lanes, background }: { lanes: LaneView[]; background: string }) {
  // Com muitas faixas, 38 pt por faixa passam da largura do celular: elas dividem a linha e as setas encolhem.
  const compact = lanes.length > COMPACT_LANES;
  const { width } = useWindowDimensions();
  // Sem recomendação do roteador, todas as setas ficam claras; com ela, apagam as que não seguem a rota.
  const guided = lanes.some((l) => l.state !== 'other');
  const arrowColor = (l: LaneView, d: LaneIndication) => {
    if (!guided) return '#CFF7E8';
    if (l.use !== d) return '#7FB8A4';
    return l.state === 'active' ? '#0B6B4F' : '#FFFFFF';
  };
  return (
    <View
      style={[styles.lanes, compact && styles.lanesCompact, { backgroundColor: background }]}
      accessible
      accessibilityLabel={`Faixas da próxima manobra, da esquerda para a direita. ${lanes.map(laneLabel).join('. ')}`}
    >
      {lanes.map((l, i) => (
        <View
          key={i}
          style={[
            styles.lane,
            compact && styles.laneCompact,
            l.state === 'active' && { backgroundColor: '#FFFFFF' },
            l.state === 'valid' && { borderColor: '#FFFFFF' },
          ]}
        >
          {l.indications.length ? (
            l.indications.map((d) => (
              <Icon key={d} name={LANE_ICON[d]} size={laneIconSize(width, lanes.length, l.indications.length, compact)} color={arrowColor(l, d)} />
            ))
          ) : (
            <View style={styles.laneBlank} />
          )}
        </View>
      ))}
    </View>
  );
}

export function NavBanner({ nav, rerouting, simulated }: { nav: NavState | null; rerouting: boolean; simulated: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const m = nav?.nextManeuver;
  const lanes = nav ? upcomingLanes(nav) : null;
  return (
    <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
      <View style={[styles.banner, { backgroundColor: t.dark ? '#0E3A2F' : '#0B6B4F' }]}>
        <Icon name={m ? ICON[maneuverIcon(m.type)] : 'navigation-variant'} color="#FFFFFF" size={44} />
        <View style={{ flex: 1 }}>
          <T variant="display" color="#FFFFFF">
            {nav ? formatDistancePtBR(nav.distanceToManeuverM) : '…'}
          </T>
          <T color="#E6FFF5" numberOfLines={2} style={{ fontSize: 17, fontWeight: '600' }}>
            {m?.instruction ?? 'Aguardando GPS'}
          </T>
        </View>
      </View>
      {lanes ? <LaneStrip lanes={lanes} background={t.dark ? '#0A2A22' : '#08533D'} /> : null}
      {nav?.thenManeuver ? (
        <View style={[styles.then, { backgroundColor: t.dark ? '#0A2A22' : '#08533D' }]}>
          <T variant="caption" color="#CFF7E8">
            Depois
          </T>
          <Icon name={ICON[maneuverIcon(nav.thenManeuver.type)]} color="#CFF7E8" size={18} />
        </View>
      ) : null}
      <View style={styles.pills}>
        {rerouting ? <Chip icon="refresh" tone="warning" label="Recalculando rota" /> : null}
        {simulated ? <Chip icon="play-speed" tone="primary" label="Simulação (não aprende)" /> : null}
        {nav?.currentStreet ? <Chip label={nav.currentStreet} /> : null}
      </View>
    </View>
  );
}

/**
 * Placa do limite do trecho atual e velocidade do GPS. Só aparece quando o OSM tem o limite do trecho;
 * a velocidade fica vermelha acima do limite.
 */
function SpeedLimit({ limitKmh, speedKmh, over }: { limitKmh: number; speedKmh: number | null; over: boolean }) {
  const t = useTheme();
  return (
    <View style={styles.speedRow} pointerEvents="none">
      <View style={styles.speedSign} accessible accessibilityLabel={`Limite de velocidade: ${limitKmh} km/h`}>
        <T color="#111111" style={styles.speedSignText}>
          {limitKmh}
        </T>
      </View>
      {speedKmh !== null ? (
        <View
          style={[styles.speedNow, { backgroundColor: over ? t.danger : t.surface, borderColor: over ? t.danger : t.border }]}
          accessible
          accessibilityLabel={`Velocidade atual: ${speedKmh} km/h${over ? ', acima do limite' : ''}`}
        >
          <T color={over ? '#FFFFFF' : t.text} style={styles.speedNowValue}>
            {speedKmh}
          </T>
          <T variant="caption" color={over ? '#FFFFFF' : t.textMuted}>
            km/h
          </T>
        </View>
      ) : null}
    </View>
  );
}

export function NavBottomBar({
  nav,
  muted,
  onReport,
  onNearbyAlerts,
  onMute,
  onStop,
  onLayout,
}: {
  nav: NavState | null;
  muted: boolean;
  onReport: () => void;
  /** Abre a folha dos alertas mais perto. Sem alertas no mapa, o botão some. */
  onNearbyAlerts?: () => void;
  onMute: () => void;
  onStop: () => void;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const pace = nav?.paceRatio ?? 1;
  return (
    <View style={[styles.bottomWrap, { paddingBottom: insets.bottom + 10 }]} pointerEvents="box-none" onLayout={onLayout}>
      {nav?.speedLimitKmh != null ? (
        <SpeedLimit limitKmh={nav.speedLimitKmh} speedKmh={nav.speedKmh} over={nav.overSpeedLimit} />
      ) : null}
      <Card style={styles.bottom}>
        <IconButton icon="close" label="Encerrar navegação" onPress={onStop} color={t.danger} />
        <View style={{ flex: 1, alignItems: 'center' }}>
          <T variant="title" color={t.success}>
            {nav ? new Date(nav.arrivalAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--'}
          </T>
          <T variant="caption">
            {nav ? `${formatDurationPtBR(nav.remainingS)} · ${formatDistancePtBR(nav.remainingM)}` : 'calculando'}
          </T>
          {Math.abs(pace - 1) > 0.12 ? (
            <T variant="caption" color={t.learn}>
              {pace > 1 ? 'Mais lento que o previsto' : 'Mais rápido que o previsto'}, ETA ajustado
            </T>
          ) : null}
        </View>
        <IconButton icon={muted ? 'volume-off' : 'volume-high'} label={muted ? 'Ativar voz' : 'Silenciar voz'} onPress={onMute} />
        {onNearbyAlerts ? <IconButton icon="map-marker-alert-outline" label="Alertas por perto" onPress={onNearbyAlerts} /> : null}
        <IconButton icon="alert-plus" label="Reportar" onPress={onReport} color={t.warning} />
      </Card>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: 12, gap: 6 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 22 },
  then: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14 },
  lanes: { flexDirection: 'row', alignSelf: 'center', maxWidth: '100%', gap: 4, padding: 6, borderRadius: 14 },
  lane: {
    minWidth: 38,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  lanesCompact: { alignSelf: 'stretch', gap: 2 },
  laneCompact: { flex: 1, minWidth: 0, paddingHorizontal: 1, overflow: 'hidden' },
  laneBlank: { width: 3, height: 18, borderRadius: 2, backgroundColor: '#7FB8A4' },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  bottomWrap: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 12, gap: 8 },
  speedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  speedSign: {
    width: 60,
    height: 60,
    borderRadius: 30,
    borderWidth: 6,
    borderColor: '#D32F2F',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedSignText: { fontSize: 22, fontWeight: '800' },
  speedNow: { minWidth: 60, height: 60, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  speedNowValue: { fontSize: 22, fontWeight: '800', lineHeight: 26 },
  bottom: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12 },
});
