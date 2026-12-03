import { useMemo } from 'react';
import { View } from 'react-native';
import { qrRuns } from '@/lib/qr';

/** Margem branca em módulos que os leitores esperam em volta do QR. */
const QUIET = 4;

/** QR em `View`s, sempre escuro sobre branco: no tema escuro, muitos leitores não leem o QR invertido. */
export function QrCode({ value, size = 232, label }: { value: string; size?: number; label: string }) {
  const { size: n, rows } = useMemo(() => qrRuns(value), [value]);
  const cell = Math.max(2, Math.floor(size / (n + QUIET * 2)));
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ alignSelf: 'center', backgroundColor: '#FFFFFF', padding: cell * QUIET, borderRadius: 12 }}
    >
      <View style={{ width: cell * n, height: cell * n }}>
        {rows.map((runs, y) =>
          runs.map(([x, w]) => (
            <View key={`${y}-${x}`} style={{ position: 'absolute', top: y * cell, left: x * cell, width: w * cell, height: cell, backgroundColor: '#000000' }} />
          )),
        )}
      </View>
    </View>
  );
}
