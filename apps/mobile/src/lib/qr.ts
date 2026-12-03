import { encode } from 'uqr';

/** Um trecho de módulos escuros seguidos numa linha do QR: coluna inicial e largura. */
export type QrRun = [start: number, length: number];

/**
 * Matriz do QR em trechos escuros por linha. Desenhar um `View` por trecho, e não por módulo, corta a contagem de
 * views para menos da metade. JS puro (`uqr`): nenhum módulo nativo, então o fingerprint do runtime não muda.
 * `border` 0: a margem branca fica com quem desenha.
 */
export function qrRuns(text: string): { size: number; rows: QrRun[][] } {
  const { size, data } = encode(text, { ecc: 'M', border: 0 });
  const rows = data.map((line) => {
    const runs: QrRun[] = [];
    let start = -1;
    line.forEach((dark, x) => {
      if (dark && start < 0) start = x;
      if (!dark && start >= 0) {
        runs.push([start, x - start]);
        start = -1;
      }
    });
    if (start >= 0) runs.push([start, line.length - start]);
    return runs;
  });
  return { size, rows };
}
