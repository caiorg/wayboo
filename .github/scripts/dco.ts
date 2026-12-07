// Confere o DCO dos commits de um PR: cada commit precisa de uma linha
// "Signed-off-by: Nome <email>" com o mesmo email do autor do commit.
// Ficam isentos os commits de merge e os dos bots em BOTS. Política em CONTRIBUTING.md.

export type Commit = { sha: string; authorName: string; authorEmail: string; message: string; parents: number };
export type Falha = { sha: string; motivo: string };

// Emails noreply dos bots do GitHub que fazem commits sem Signed-off-by.
const BOTS = new Set([
  '49699333+dependabot[bot]@users.noreply.github.com',
  '41898282+github-actions[bot]@users.noreply.github.com',
]);

const SIGNOFF = /^Signed-off-by:[ \t]*\S.*?[ \t]*<([^<>\s]+)>[ \t]*$/gim;

export function signoffEmails(message: string): string[] {
  return [...message.replace(/\r\n/g, '\n').matchAll(SIGNOFF)].map((m) => m[1].toLowerCase());
}

export function verificar(commits: Commit[]): Falha[] {
  return commits.flatMap((c) => {
    const autor = c.authorEmail.toLowerCase();
    if (c.parents > 1 || BOTS.has(autor)) return [];
    const emails = signoffEmails(c.message);
    if (emails.includes(autor)) return [];
    const motivo = emails.length
      ? `nenhum Signed-off-by com o email do autor <${c.authorEmail}>`
      : 'sem Signed-off-by';
    return [{ sha: c.sha, motivo }];
  });
}

type ApiCommit = {
  sha: string;
  parents: unknown[];
  commit: { message: string; author: { name: string; email: string } | null };
};

async function main() {
  const env = (name: string) => {
    const value = process.env[name];
    if (!value) throw new Error(`falta ${name}`);
    return value;
  };
  const event = JSON.parse(await Bun.file(env('GITHUB_EVENT_PATH')).text());
  const pr: { number: number; commits: number } = event.pull_request;
  // A API de commits de um PR devolve no máximo 250.
  if (pr.commits > 250) {
    console.log(`::error::O PR tem ${pr.commits} commits, acima dos 250 que a API do GitHub lista. Divida o PR.`);
    process.exit(1);
  }

  const api = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const commits: Commit[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`${api}/repos/${env('GITHUB_REPOSITORY')}/pulls/${pr.number}/commits?per_page=100&page=${page}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${env('GITHUB_TOKEN')}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (!res.ok) throw new Error(`GitHub respondeu ${res.status}: ${await res.text()}`);
    const lote = (await res.json()) as ApiCommit[];
    for (const c of lote) {
      commits.push({
        sha: c.sha,
        authorName: c.commit.author?.name ?? '',
        authorEmail: c.commit.author?.email ?? '',
        message: c.commit.message,
        parents: c.parents.length,
      });
    }
    if (lote.length < 100) break;
  }

  const falhas = verificar(commits);
  if (!falhas.length) {
    console.log(`DCO ok: ${commits.length} commit(s) conferido(s).`);
    return;
  }
  for (const f of falhas) console.log(`::error::${f.sha.slice(0, 12)}: ${f.motivo}`);
  console.log(
    [
      '',
      `${falhas.length} commit(s) sem assinatura válida.`,
      'Assine com `git commit -s`. Para corrigir commits já feitos:',
      '  git fetch origin && git rebase --signoff origin/main && git push --force-with-lease',
      'Detalhes em CONTRIBUTING.md, seção "Corrigir commits sem assinatura".',
    ].join('\n'),
  );
  process.exit(1);
}

if (import.meta.main) await main();
