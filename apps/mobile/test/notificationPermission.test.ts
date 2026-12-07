import { Alert, PermissionsAndroid } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askNotificationPermission } from '../src/lib/notificationPermission';
import { useSettings } from '../src/lib/store';

const h = vi.hoisted(() => ({ os: 'android', version: 33 as number | string }));

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return h.os;
    },
    get Version() {
      return h.version;
    },
  },
  Alert: { alert: vi.fn() },
  PermissionsAndroid: {
    PERMISSIONS: { POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS' },
    RESULTS: { GRANTED: 'granted', DENIED: 'denied', NEVER_ASK_AGAIN: 'never_ask_again' },
    check: vi.fn(async () => false),
    request: vi.fn(async () => 'granted'),
  },
}));
vi.mock('../src/lib/store', async () => {
  const { create } = await import('zustand');
  return {
    useSettings: create<{ notificationPrompt: string; set: (p: object) => void }>((set) => ({
      notificationPrompt: 'none',
      set: (p) => set(p),
    })),
  };
});

const alert = vi.mocked(Alert.alert);
const check = vi.mocked(PermissionsAndroid.check);
const request = vi.mocked(PermissionsAndroid.request);
const PERMISSION = 'android.permission.POST_NOTIFICATIONS';

/** Toca no botão da explicação assim que ela aparece. */
function continueOnExplain() {
  alert.mockImplementation((_title, _message, buttons) => buttons?.[0]?.onPress?.());
}

beforeEach(() => {
  vi.clearAllMocks();
  h.os = 'android';
  h.version = 33;
  useSettings.setState({ notificationPrompt: 'none' });
  continueOnExplain();
});

describe('askNotificationPermission no Android 13+', () => {
  it('na primeira vez, explica antes de pedir e guarda que a explicação apareceu', async () => {
    const order: string[] = [];
    alert.mockImplementation((_t, _m, buttons) => {
      order.push('explicação');
      buttons?.[0]?.onPress?.();
    });
    request.mockImplementationOnce(async () => {
      order.push('pedido');
      return 'granted';
    });
    await askNotificationPermission();
    expect(order).toEqual(['explicação', 'pedido']);
    expect(alert.mock.calls[0]?.[1]).toMatch(/continua com a tela bloqueada/);
    expect(alert.mock.calls[0]?.[3]).toMatchObject({ cancelable: false });
    // Sem `rationale`: o diálogo do RN repetiria a explicação nos pedidos seguintes.
    expect(request).toHaveBeenCalledWith(PERMISSION);
    expect(useSettings.getState().notificationPrompt).toBe('explained');
  });

  it('espera o toque em Continuar para pedir', async () => {
    let tap!: () => void;
    alert.mockImplementation((_t, _m, buttons) => (tap = () => buttons?.[0]?.onPress?.()));
    const asking = askNotificationPermission();
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(request).not.toHaveBeenCalled();
    tap();
    await asking;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('outro alerta fechar a explicação por código não trava o pedido', async () => {
    alert.mockImplementation((_t, _m, _buttons, options) => options?.onDismiss?.());
    await askNotificationPermission();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('com a permissão já concedida, não explica nem pede', async () => {
    check.mockResolvedValueOnce(true);
    await askNotificationPermission();
    expect(check).toHaveBeenCalledWith(PERMISSION);
    expect(alert).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('depois de uma recusa simples, pede de novo sem repetir a explicação', async () => {
    request.mockResolvedValueOnce('denied');
    await askNotificationPermission();
    expect(useSettings.getState().notificationPrompt).toBe('denied');
    await askNotificationPermission();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('fechar o diálogo sem escolher, mesmo mais de uma vez, não conta como recusa definitiva', async () => {
    // Sem recusa anterior, o Android não pede justificativa e o RN devolve `never_ask_again`.
    request.mockResolvedValueOnce('never_ask_again').mockResolvedValueOnce('never_ask_again').mockResolvedValueOnce('never_ask_again');
    await askNotificationPermission();
    await askNotificationPermission();
    expect(useSettings.getState().notificationPrompt).toBe('explained');
    await askNotificationPermission();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('depois de uma recusa definitiva, não pede mais', async () => {
    request.mockResolvedValueOnce('denied').mockResolvedValueOnce('never_ask_again');
    await askNotificationPermission();
    await askNotificationPermission();
    expect(useSettings.getState().notificationPrompt).toBe('blocked');
    vi.clearAllMocks();
    await askNotificationPermission();
    expect(check).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('erro do sistema não rejeita: a navegação segue', async () => {
    request.mockRejectedValueOnce(new Error('Tried to use permissions API while not attached to an Activity.'));
    await expect(askNotificationPermission()).resolves.toBeUndefined();
    check.mockRejectedValueOnce(new Error('PermissionsAndroid is not installed correctly.'));
    await expect(askNotificationPermission()).resolves.toBeUndefined();
  });
});

describe('askNotificationPermission fora do Android 13+', () => {
  it.each([
    ['Android 12', 'android', 32],
    ['iOS', 'ios', '18.0'],
    ['web', 'web', ''],
  ])('no %s, não explica nem pede', async (_name, os, version) => {
    h.os = os;
    h.version = version;
    await askNotificationPermission();
    expect(check).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(useSettings.getState().notificationPrompt).toBe('none');
  });
});
