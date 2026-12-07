import { describe, expect, test } from 'bun:test';
import { type Commit, signoffEmails, verificar } from './dco';

const commit = (over: Partial<Commit>): Commit => ({
  sha: 'abc123',
  authorName: 'Ana Souza',
  authorEmail: 'ana@exemplo.org',
  message: 'feat(api): algo\n\nSigned-off-by: Ana Souza <ana@exemplo.org>',
  parents: 1,
  ...over,
});

describe('signoffEmails', () => {
  test('lê várias linhas e ignora maiúsculas', () => {
    const msg = 'fix: x\r\n\r\nsigned-off-by: Ana <Ana@Exemplo.org>\r\nSigned-off-by: Bia <bia@exemplo.org>';
    expect(signoffEmails(msg)).toEqual(['ana@exemplo.org', 'bia@exemplo.org']);
  });

  test('exige nome e email entre <>', () => {
    expect(signoffEmails('Signed-off-by: <ana@exemplo.org>')).toEqual([]);
    expect(signoffEmails('Signed-off-by: Ana ana@exemplo.org')).toEqual([]);
    expect(signoffEmails('texto Signed-off-by: Ana <ana@exemplo.org>')).toEqual([]);
  });
});

describe('verificar', () => {
  test('aceita assinatura com o email do autor, sem diferenciar maiúsculas', () => {
    expect(verificar([commit({ authorEmail: 'ANA@exemplo.org' })])).toEqual([]);
  });

  test('aceita nome diferente se o email confere', () => {
    expect(verificar([commit({ authorName: 'Ana S.' })])).toEqual([]);
  });

  test('recusa commit sem Signed-off-by', () => {
    expect(verificar([commit({ message: 'feat: algo' })])).toEqual([{ sha: 'abc123', motivo: 'sem Signed-off-by' }]);
  });

  test('recusa assinatura de outra pessoa', () => {
    const [falha] = verificar([commit({ message: 'feat: algo\n\nSigned-off-by: Bia <bia@exemplo.org>' })]);
    expect(falha.motivo).toContain('<ana@exemplo.org>');
  });

  test('isenta merges e os bots listados', () => {
    const semAssinatura = { message: 'chore: algo' };
    expect(
      verificar([
        commit({ ...semAssinatura, parents: 2 }),
        commit({ ...semAssinatura, authorEmail: '49699333+dependabot[bot]@users.noreply.github.com' }),
        commit({ ...semAssinatura, authorEmail: '41898282+github-actions[bot]@users.noreply.github.com' }),
      ]),
    ).toEqual([]);
  });

  test('não isenta outro autor com [bot] no nome', () => {
    expect(verificar([commit({ authorName: 'x[bot]', message: 'chore: algo' })])).toHaveLength(1);
  });
});
