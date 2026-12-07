import { describe, expect, it } from 'vitest';
import { countdown, pairingCodeInput, pairingErrorMessage, secondsLeft, typingPairingCode } from '../src/lib/pairing';

describe('código de pareamento', () => {
  it('aceita o código digitado, colado ou lido do link do QR', () => {
    expect(pairingCodeInput('ABCD-EFGH')).toBe('ABCD-EFGH');
    expect(pairingCodeInput(' abcd efgh ')).toBe('ABCD-EFGH');
    expect(pairingCodeInput('wayboo://pair?code=ABCD-EFGH')).toBe('ABCD-EFGH');
    expect(pairingCodeInput('https://app.exemplo/pair?x=1&code=abcd%2Defgh')).toBe('ABCD-EFGH');
  });

  it('recusa tamanho errado e símbolos fora do alfabeto (0, O, 1, I, L)', () => {
    expect(pairingCodeInput('ABCD-EFG')).toBeNull();
    expect(pairingCodeInput('ABCD-EFGHJ')).toBeNull();
    for (const c of ['0', 'O', '1', 'I', 'L']) expect(pairingCodeInput(`ABCD-EFG${c}`)).toBeNull();
    expect(pairingCodeInput('')).toBeNull();
  });

  it('formata enquanto digita', () => {
    expect(typingPairingCode('ab')).toBe('AB');
    expect(typingPairingCode('abcd')).toBe('ABCD');
    expect(typingPairingCode('abcde')).toBe('ABCD-E');
    expect(typingPairingCode('ab cd-ef gh ij')).toBe('ABCD-EFGH');
    expect(typingPairingCode('wayboo://pair?code=ABCD-EFGH')).toBe('ABCD-EFGH');
  });

  it('conta o tempo que falta', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    expect(secondsLeft('2026-12-06T12:04:05Z', now)).toBe(245);
    expect(secondsLeft('2026-12-06T11:59:00Z', now)).toBe(0);
    expect(countdown(245)).toBe('4:05');
    expect(countdown(0)).toBe('0:00');
  });

  it('explica os erros do servidor', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    expect(pairingErrorMessage({ status: 403, message: 'x' })).toBe('Código inválido, vencido ou já usado. Gere outro no aparelho conectado.');
    expect(pairingErrorMessage({ status: 429, message: 'x', retryAfter: '30' }, now)).toBe('Muitas tentativas. Tente de novo em 30 s.');
    expect(pairingErrorMessage({ status: 429, message: 'x', retryAfter: null }, now)).toBe('Muitas tentativas. Espere um pouco e tente de novo.');
    expect(pairingErrorMessage({ status: 404, message: 'Erro 404' })).toMatch(/Atualize a API/);
    expect(pairingErrorMessage({ status: 409, message: 'Este aparelho já está conectado a essa conta' })).toBe('Este aparelho já está conectado a essa conta');
    expect(pairingErrorMessage(new Error('falhou ao salvar'))).toBe('falhou ao salvar');
  });
});
