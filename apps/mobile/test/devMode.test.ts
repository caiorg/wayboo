import { describe, expect, it } from 'vitest';
import {
  accountIdInput,
  adminErrorMessage,
  adminStage,
  logLine,
  retryAfterSeconds,
  settingInput,
  staleAfter,
  tapCounter,
  tapHint,
  totpInput,
} from '../src/lib/devMode';
import { qrRuns } from '../src/lib/qr';

const err = (status: number, message: string, retryAfter: string | null = null) => Object.assign(new Error(message), { status, retryAfter });

describe('7 toques na versão', () => {
  it('liga no sétimo toque seguido e recomeça depois', () => {
    const c = tapCounter(7, 1500);
    const left = [0, 100, 200, 300, 400, 500, 600].map((t) => c.tap(t));
    expect(left).toEqual([6, 5, 4, 3, 2, 1, 0]);
    expect(c.tap(700)).toBe(6);
  });

  it('uma pausa longa recomeça a contagem', () => {
    const c = tapCounter(7, 1500);
    for (const t of [0, 100, 200, 300, 400]) c.tap(t);
    expect(c.tap(2000)).toBe(6);
  });

  it('mostra quantos faltam só depois de alguns toques', () => {
    expect(tapHint(6, false)).toBeNull();
    expect(tapHint(5, false)).toBeNull();
    expect(tapHint(4, false)).toBe('Faltam 4 toques para ligar o modo desenvolvedor.');
    expect(tapHint(1, false)).toBe('Falta 1 toque para ligar o modo desenvolvedor.');
    expect(tapHint(0, false)).toBe('Modo desenvolvedor ligado.');
    expect(tapHint(6, true)).toBe('O modo desenvolvedor já está ligado.');
  });
});

describe('etapa da área de desenvolvedor', () => {
  const me = { userId: 'u', developer: false, totp: false, activationPending: false };

  it('sem papel: campo do código só com ativação pendente', () => {
    expect(adminStage({ ...me, activationPending: true })).toBe('activate');
    expect(adminStage(me)).toBe('no-role');
  });

  it('com papel: autenticador antes dos controles', () => {
    expect(adminStage({ ...me, developer: true })).toBe('totp');
    expect(adminStage({ ...me, developer: true, totp: true })).toBe('ready');
    // Papel já existe: a ativação pendente não importa.
    expect(adminStage({ ...me, developer: true, totp: true, activationPending: true })).toBe('ready');
  });
});

describe('mensagens de erro', () => {
  it('429 usa o Retry-After em segundos ou data HTTP', () => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    expect(adminErrorMessage(err(429, 'Muitas tentativas de ativação. Tente de novo em 840 s.', '840'), now)).toBe(
      'Muitas tentativas. Tente de novo em 14 minutos.',
    );
    expect(adminErrorMessage(err(429, 'x', '30'), now)).toBe('Muitas tentativas. Tente de novo em 30 s.');
    expect(adminErrorMessage(err(429, 'x', 'Thu, 03 Dec 2026 12:01:00 GMT'), now)).toBe('Muitas tentativas. Tente de novo em 1 minuto.');
    expect(adminErrorMessage(err(429, 'x', null), now)).toBe('Muitas tentativas. Espere um pouco e tente de novo.');
    expect(retryAfterSeconds('lixo')).toBeNull();
  });

  it('403 e 409 da API passam como vieram; sem mensagem, ganham explicação', () => {
    expect(adminErrorMessage(err(403, 'Código do autenticador inválido ou já usado'))).toBe('Código do autenticador inválido ou já usado');
    expect(adminErrorMessage(err(409, 'Não dá para tirar o papel do último desenvolvedor'))).toBe('Não dá para tirar o papel do último desenvolvedor');
    expect(adminErrorMessage(err(403, 'Erro 403'))).toMatch(/permissão/);
    expect(adminErrorMessage(err(409, 'Erro 409'))).toMatch(/Atualize/);
    expect(adminErrorMessage(err(0, 'Sem conexão com o servidor (x).'))).toBe('Sem conexão com o servidor (x).');
  });

  it('relê o papel só quando ele pode ter mudado', () => {
    expect(staleAfter(err(403, 'Esta conta não tem o papel de desenvolvedor'))).toBe(true);
    expect(staleAfter(err(403, 'Cadastre o autenticador antes de fazer mudanças'))).toBe(true);
    expect(staleAfter(err(409, 'O autenticador já está cadastrado'))).toBe(true);
    expect(staleAfter(err(403, 'Código do autenticador inválido ou já usado'))).toBe(false);
    expect(staleAfter(err(403, 'Código de ativação inválido ou já usado'))).toBe(false);
    expect(staleAfter(err(409, 'Não dá para tirar o papel do último desenvolvedor'))).toBe(false);
    expect(staleAfter(err(429, 'x'))).toBe(false);
  });
});

describe('entradas', () => {
  it('código do autenticador: 6 dígitos, espaços saem', () => {
    expect(totpInput('123 456')).toBe('123456');
    expect(totpInput('12345')).toBeNull();
    expect(totpInput('12345a')).toBeNull();
  });

  it('limite: inteiro dentro dos limites', () => {
    const s = { min: 2, max: 100 };
    expect(settingInput(' 5 ', s)).toEqual({ value: 5 });
    expect(settingInput('1', s)).toEqual({ error: 'Use um número inteiro de 2 a 100.' });
    expect(settingInput('101', s)).toHaveProperty('error');
    expect(settingInput('2.5', s)).toHaveProperty('error');
    expect(settingInput('', s)).toHaveProperty('error');
  });

  it('id da conta: UUID completo', () => {
    expect(accountIdInput(' 3F2504E0-4F89-11D3-9A0C-0305E82C3301 ')).toBe('3f2504e0-4f89-11d3-9a0c-0305e82c3301');
    expect(accountIdInput('3f2504e0')).toBeNull();
  });
});

describe('registro', () => {
  const base = { id: 1, at: '2026-12-03T12:00:00Z', actor: 'aaaaaaaa-1111-4111-8111-111111111111' };

  it('mudança de limite mostra o nome, o antes e o depois', () => {
    const line = logLine({ ...base, action: 'setting.set', target: 'liveTrafficMinUsers', oldValue: '3', newValue: '5' }, {
      liveTrafficMinUsers: 'Mínimo de usuários do trânsito ao vivo',
    });
    expect(line).toEqual({ title: 'Limite alterado', detail: 'Mínimo de usuários do trânsito ao vivo: 3 → 5 · por aaaaaaaa' });
  });

  it('papel mostra a conta pelo id curto', () => {
    const line = logLine({ ...base, action: 'role.grant', target: 'bbbbbbbb-2222-4222-8222-222222222222', oldValue: null, newValue: 'developer' });
    expect(line).toEqual({ title: 'Papel dado', detail: 'conta bbbbbbbb · por aaaaaaaa' });
  });
});

describe('QR', () => {
  it('trechos escuros cobrem o padrão de posição dos cantos', () => {
    const { size, rows } = qrRuns('otpauth://totp/Wayboo:abcdef12?secret=JBSWY3DPEHPK3PXP&issuer=Wayboo');
    expect(rows).toHaveLength(size);
    expect(size).toBeGreaterThanOrEqual(21);
    // Primeira linha: 7 módulos escuros no canto esquerdo e 7 no direito.
    expect(rows[0]![0]).toEqual([0, 7]);
    expect(rows[0]!.at(-1)).toEqual([size - 7, 7]);
    // Segunda linha do padrão: escuro, 5 claros, escuro.
    expect(rows[1]!.slice(0, 2)).toEqual([
      [0, 1],
      [6, 1],
    ]);
    for (const runs of rows) for (const [x, w] of runs) expect(x + w).toBeLessThanOrEqual(size);
  });
});
