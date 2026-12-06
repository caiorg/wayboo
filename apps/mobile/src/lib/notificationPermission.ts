import { Alert, PermissionsAndroid, Platform } from 'react-native';
import { useSettings } from './store';

/** Android 13 (API 33) criou a permissão `POST_NOTIFICATIONS`. Antes dele, notificações não pedem permissão. */
const FIRST_API_WITH_PERMISSION = 33;

const TITLE = 'Navegar com a tela bloqueada';
const MESSAGE =
  'A navegação continua com a tela bloqueada e mostra uma notificação para você voltar ao mapa com um toque. ' +
  'Permita as notificações para vê-la. Sem elas, a navegação funciona do mesmo jeito.';

/**
 * Explicação antes do primeiro pedido do sistema. O `rationale` do `PermissionsAndroid` não serve: só aparece depois de
 * uma recusa e repetiria a explicação a cada pedido seguinte.
 */
function explain(): Promise<void> {
  return new Promise((resolve) => {
    // `cancelable: false` só impede o toque fora. Outro alerta fecha este por código e chama `onDismiss`, não `onPress`.
    Alert.alert(TITLE, MESSAGE, [{ text: 'Continuar', onPress: () => resolve() }], { cancelable: false, onDismiss: () => resolve() });
  });
}

/**
 * Pede `POST_NOTIFICATIONS` ao iniciar uma navegação no Android 13+. Sem a permissão, o serviço em primeiro plano da
 * navegação roda, mas a notificação dele não aparece na gaveta. A explicação aparece uma vez; o pedido se repete a cada
 * navegação até o usuário aceitar ou recusar de vez. Nunca rejeita: recusar não bloqueia a navegação.
 */
export async function askNotificationPermission(): Promise<void> {
  if (Platform.OS !== 'android' || Number(Platform.Version) < FIRST_API_WITH_PERMISSION) return;
  const { notificationPrompt, set } = useSettings.getState();
  if (notificationPrompt === 'blocked') return;
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  try {
    if (await PermissionsAndroid.check(permission)) return;
    if (notificationPrompt === 'none') {
      await explain();
      set({ notificationPrompt: 'explained' });
    }
    // O RN só entrega o resultado com a Activity em primeiro plano: quem chama pode ligar o serviço em seguida.
    const result = await PermissionsAndroid.request(permission);
    // O RN devolve `never_ask_again` sempre que o Android não pede justificativa, o que inclui fechar o diálogo sem
    // escolher antes de qualquer recusa. A primeira recusa devolve `denied`; só um `never_ask_again` depois dela é definitivo.
    if (result === PermissionsAndroid.RESULTS.DENIED) set({ notificationPrompt: 'denied' });
    else if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN && notificationPrompt === 'denied') set({ notificationPrompt: 'blocked' });
  } catch {
    // Sem a permissão, a navegação segue igual; só a notificação fica fora da gaveta.
  }
}
