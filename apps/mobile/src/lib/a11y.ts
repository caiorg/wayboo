import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * Os `count` primeiros de `items`, com `pinned` por último. Com leitor de tela, `pinned` é o único caminho
 * até o que ele abre (os marcadores do mapa não são acessíveis) e fica no lugar do último que caberia.
 */
export function fitWithPinned<T>(items: T[], pinned: T | null, count: number, screenReader: boolean): T[] {
  const all = pinned ? [...items, pinned] : items;
  if (!pinned || !screenReader || count < 1 || count >= all.length) return all.slice(0, count);
  return [...items.slice(0, count - 1), pinned];
}

/** Leitor de tela ligado. Na web, o react-native-web sempre responde que sim. */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((v) => alive && setOn(v));
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setOn);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return on;
}
