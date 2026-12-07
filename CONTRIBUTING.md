# Como contribuir

As convenções do projeto estão na seção [Como contribuir](README.md#como-contribuir) do README: comandos que o CI roda, Conventional Commits, revisão do CodeRabbit e imagens de PR. Este arquivo descreve o caminho de uma contribuição e o DCO, que todo commit precisa seguir. A licença das contribuições e os compromissos do projeto estão em [`GOVERNANCE.md`](GOVERNANCE.md).

## Passo a passo

1. Abra uma [issue](https://github.com/caiorg/wayboo/issues) para bug ou proposta.
2. Prepare o ambiente pela seção [Desenvolvimento](README.md#desenvolvimento) do README.
3. Faça cada commit com `git commit -s`, que adiciona a assinatura do [DCO](#dco). A mensagem segue Conventional Commits em português, como o README descreve.
4. Antes de abrir o PR, rode os comandos listados em [Como contribuir](README.md#como-contribuir).
5. Abra o PR para `main`. O título também segue Conventional Commits.
6. Se o PR tiver screenshots, suba as imagens na branch `assets/pr-screenshots` e linke pela URL raw, como o README explica.
7. O CodeRabbit revisa o PR. Responda aos comentários dele antes do merge.
8. O check `DCO` precisa passar. Ele roda em todo PR.

## DCO

O Wayboo usa o Developer Certificate of Origin 1.1 e não usa CLA. Quem assina um commit declara que o texto abaixo vale para aquela contribuição. A contribuição entra sob a [AGPL-3.0](LICENSE), e o autor continua dono dos direitos autorais dela.

Texto oficial, de <https://developercertificate.org>:

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

### Como assinar

`git commit -s` adiciona esta linha ao fim da mensagem, com o `user.name` e o `user.email` do seu Git:

```text
Signed-off-by: Seu Nome <voce@exemplo.org>
```

O check `DCO` exige, em cada commit do PR, um `Signed-off-by` com o mesmo email do autor do commit. Ele não diferencia maiúsculas no email e não compara o nome. Num commit com mais de um autor, cada pessoa adiciona a própria linha.

Commits feitos pela interface do GitHub, como uma sugestão aceita no review, também precisam da linha. Escreva o `Signed-off-by` na descrição do commit antes de confirmar.

### Corrigir commits sem assinatura

Para assinar só o último commit:

```sh
git commit --amend --no-edit -s
git push --force-with-lease
```

Para assinar todos os commits da branch:

```sh
git fetch origin
git rebase --signoff origin/main
git push --force-with-lease
```

O `--signoff` adiciona a sua assinatura. Se a branch tiver commits de outra pessoa, ela precisa assinar os dela.

### O que fica fora do check

- Commits de merge, como os do botão "Update branch" do GitHub.
- Commits do `dependabot[bot]` e do `github-actions[bot]`.
- Os commits que já estavam na `main` antes da adoção do DCO. Todo commit de um PR precisa de assinatura, inclusive commit antigo num PR reaberto.

A regra está em [`.github/scripts/dco.ts`](.github/scripts/dco.ts).
