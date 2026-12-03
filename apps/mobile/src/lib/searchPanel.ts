import { BackHandler, Keyboard, Platform } from 'react-native';

/** Altura mínima da lista de resultados (cerca de dois itens), mesmo com pouco espaço acima do teclado. */
export const LIST_MIN_HEIGHT = 112;
/** Folga entre o fim da lista e o teclado ou a borda de baixo. */
export const LIST_GAP = 8;

/**
 * Altura máxima da lista que começa em `listTop` (coordenadas da janela). O limite de baixo é o topo do teclado
 * ou o fim da janela, o que vier antes: no Android com `adjustResize` a janela já encolhe e os dois coincidem.
 * Na web, a altura da janela já desconta o teclado (o react-native-web mede pelo `visualViewport`).
 */
export function listMaxHeight(windowHeight: number, keyboardTop: number | null, listTop: number, bottomInset: number): number {
  const bottom = keyboardTop === null ? windowHeight - bottomInset : Math.min(windowHeight, keyboardTop);
  return Math.max(LIST_MIN_HEIGHT, Math.floor(bottom - listTop - LIST_GAP));
}

/** Avisa o topo do teclado na tela (`null` quando ele fecha). Na web os eventos não existem e nada é avisado. */
export function subscribeKeyboardTop(onChange: (top: number | null) => void): () => void {
  const show = Keyboard.addListener('keyboardDidShow', (e) => onChange(e.endCoordinates.screenY));
  const hide = Keyboard.addListener('keyboardDidHide', () => onChange(null));
  return () => {
    show.remove();
    hide.remove();
  };
}

/**
 * No Android, o botão voltar chama `onBack` e não sai da tela. Com o teclado aberto, o primeiro toque só o recolhe
 * (o sistema consome o evento); o segundo chega aqui. Nas outras plataformas não há botão voltar.
 */
export function subscribeHardwareBack(onBack: () => void): () => void {
  if (Platform.OS !== 'android') return () => {};
  const sub = BackHandler.addEventListener('hardwareBackPress', () => {
    onBack();
    return true;
  });
  return () => sub.remove();
}
