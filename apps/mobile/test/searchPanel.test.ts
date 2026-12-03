import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (e?: unknown) => unknown;
const keyboard = new Map<string, Listener>();
const back = new Map<string, Listener>();
const platform = { OS: 'android' };

vi.mock('react-native', () => ({
  Platform: platform,
  Keyboard: {
    addListener: (name: string, fn: Listener) => {
      keyboard.set(name, fn);
      return { remove: () => keyboard.delete(name) };
    },
  },
  BackHandler: {
    addEventListener: (name: string, fn: Listener) => {
      back.set(name, fn);
      return { remove: () => back.delete(name) };
    },
  },
}));

const { LIST_GAP, listMaxHeight, subscribeCloseKeys, subscribeKeyboardTop } = await import('../src/lib/searchPanel');

beforeEach(() => {
  keyboard.clear();
  back.clear();
  platform.OS = 'android';
});

describe('listMaxHeight', () => {
  it('com o teclado aberto, a lista termina acima dele', () => {
    // iPhone SE: 667 de altura, teclado a partir de 407, lista começa em 86.
    expect(listMaxHeight(667, 407, 86, 0)).toBe(407 - 86 - LIST_GAP);
  });

  it('sem teclado, respeita a área segura de baixo', () => {
    expect(listMaxHeight(800, null, 100, 34)).toBe(800 - 34 - 100 - LIST_GAP);
  });

  it('se a janela já encolheu com o teclado (Android com adjustResize), não desconta duas vezes', () => {
    expect(listMaxHeight(360, 380, 86, 0)).toBe(360 - 86 - LIST_GAP);
  });

  it('com pouco espaço, encolhe sem passar por trás do teclado', () => {
    expect(listMaxHeight(400, 150, 86, 0)).toBe(150 - 86 - LIST_GAP);
    expect(listMaxHeight(400, 80, 86, 0)).toBe(0);
  });
});

describe('subscribeKeyboardTop', () => {
  it('avisa o topo do teclado ao abrir e null ao fechar', () => {
    const seen: (number | null)[] = [];
    const off = subscribeKeyboardTop((top) => seen.push(top));
    keyboard.get('keyboardDidShow')?.({ endCoordinates: { screenY: 420, height: 260 } });
    keyboard.get('keyboardDidHide')?.();
    expect(seen).toEqual([420, null]);
    off();
    expect(keyboard.size).toBe(0);
  });
});

describe('subscribeCloseKeys', () => {
  it('no Android, o voltar chama o callback e não sai da tela', () => {
    const onClose = vi.fn();
    const off = subscribeCloseKeys(onClose);
    expect(back.get('hardwareBackPress')?.()).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    off();
    expect(back.size).toBe(0);
  });

  it('na web, Esc em qualquer lugar da página fecha; outras teclas não', () => {
    platform.OS = 'web';
    const keys = new Map<string, (e: { key: string }) => void>();
    vi.stubGlobal('document', {
      addEventListener: (name: string, fn: (e: { key: string }) => void) => keys.set(name, fn),
      removeEventListener: (name: string) => keys.delete(name),
    });
    const onClose = vi.fn();
    const off = subscribeCloseKeys(onClose);
    keys.get('keydown')?.({ key: 'Tab' });
    keys.get('keydown')?.({ key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    off();
    expect(keys.size).toBe(0);
    expect(back.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('no iOS não registra nada', () => {
    platform.OS = 'ios';
    subscribeCloseKeys(vi.fn())();
    expect(back.size).toBe(0);
  });
});
