import { BackHandler, Keyboard, Platform } from 'react-native';

/** Folga entre o fim da lista e o teclado ou a borda de baixo. */
export const LIST_GAP = 8;

/**
 * Altura máxima da lista que começa em `listTop` (coordenadas da janela). O limite de baixo é o topo do teclado
 * ou o fim da janela, o que vier antes: no Android com `adjustResize` a janela já encolhe e os dois coincidem.
 * Na web, a altura da janela já desconta o teclado (o react-native-web mede pelo `visualViewport`).
 * Com pouco espaço, a lista fica baixa mas rolável: nunca passa por trás do teclado.
 */
export function listMaxHeight(windowHeight: number, keyboardTop: number | null, listTop: number, bottomInset: number): number {
  const bottom = keyboardTop === null ? windowHeight - bottomInset : Math.min(windowHeight, keyboardTop);
  return Math.max(0, Math.floor(bottom - listTop - LIST_GAP));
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
 * Teclas de fechar. No Android, o botão voltar chama `onClose` e não sai da tela; com o teclado aberto, o primeiro
 * toque só o recolhe (o sistema consome o evento) e o segundo chega aqui. Na web, Esc fecha com o foco em qualquer
 * lugar da página, inclusive nos botões do painel. No iOS não há tecla; o leitor de tela usa `onAccessibilityEscape`.
 */
export function subscribeCloseKeys(onClose: () => void): () => void {
  if (Platform.OS === 'android') {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }
  if (Platform.OS === 'web') {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    // Captura: o TextInput do react-native-web interrompe a propagação das teclas.
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }
  return () => {};
}
