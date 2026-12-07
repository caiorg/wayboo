<h1 align="center">Wayboo</h1>

<p align="center">
  App de navegação para Android, iOS e web que aprende quanto você leva em cada trecho e roda num servidor seu.
</p>

<p align="center">
  <a href="README.en-US.md">English</a> · <strong>Português</strong>
</p>

<p align="center">
  <a href="https://github.com/caiorg/wayboo/actions/workflows/ci.yml"><img src="https://github.com/caiorg/wayboo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/caiorg/wayboo" alt="Licença: AGPL-3.0"></a>
  <a href="https://wayboo.vercel.app"><img src="https://img.shields.io/badge/demo-wayboo.vercel.app-2563eb" alt="Demo web em wayboo.vercel.app"></a>
</p>

## TL;DR

- **Previsão que aprende.** O Wayboo mede quanto você leva em cada trecho de rua, por dia útil, sábado ou domingo e por faixa de 30 minutos, e usa isso na próxima previsão de chegada.
- **Servidor seu.** `docker compose up` sobe API, rotas, busca e mapa numa máquina sua. Depois do preparo, só três coisas saem da máquina: o clima, que é opcional, a IA, se o provedor for remoto, e a renovação do certificado, se você usar HTTPS com domínio.
- **Poucos dados.** Não há nome, e-mail nem telefone. No padrão, o rastro GPS sai do banco na primeira limpeza horária depois de 24 horas do fim da viagem. Ajustes exporta ou apaga seus dados com um toque.
- **Trânsito ao vivo com opt-in.** Com os valores padrão, um trecho só aparece quando pelo menos 3 contas, fora a de quem pede a rota, passaram por ele nos últimos 15 minutos.
- **IA opcional.** O copiloto usa Anthropic, OpenAI, OpenRouter ou um Ollama local. Sem IA, ele segue regras fixas.
- **Gratuito.** O código é AGPL-3.0, e o self-host é e vai continuar gratuito.

<table align="center">
  <tr>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-112/ao-vivo-dark-pixel5.png">
        <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-112/ao-vivo-light-pixel5.png" width="240" alt="Plano de rota com resumo do copiloto, trânsito ao vivo e duas rotas comparadas">
      </picture>
      <br><sub>Plano de rota com copiloto e trânsito ao vivo</sub>
    </td>
    <td align="center" width="33%">
      <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-87/nav-393.png" width="240" alt="Navegação com instrução de manobra, próxima manobra e chegada prevista">
      <br><sub>Navegação com manobra e chegada prevista</sub>
    </td>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-63-64/alertas-escuro.png">
        <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-63-64/alertas.png" width="240" alt="Mapa com alertas da comunidade agrupados">
      </picture>
      <br><sub>Alertas da comunidade no mapa</sub>
    </td>
  </tr>
</table>

## O que já funciona

### Previsão de chegada que aprende

A previsão parte do tempo sem trânsito que o roteador (Valhalla) dá para cada trecho e aplica a razão que o Wayboo mediu ali. Ela vem com faixa de incerteza, por exemplo "11 min (entre 8 min e 15 min)".

```mermaid
flowchart LR
  R["Valhalla<br/>tempo sem trânsito"] --> M["Modelo de ETA"]
  H["Seu histórico por trecho,<br/>tipo de dia e faixa de 30 min"] --> M
  C["Padrão coletivo por<br/>tipo de dia e faixa"] --> M
  L["Trânsito ao vivo<br/>só com opt-in"] --> M
  F["Chuva, visibilidade<br/>e alertas na rota"] --> M
  M --> E["11 min<br/>entre 8 e 15 min"]
```

<details>
<summary>Como o modelo funciona</summary>

- O Wayboo aprende a razão entre o tempo medido e o do roteador, por trecho, tipo de dia e faixa de 30 minutos, e dá menos peso às medidas antigas.
- Feriado conta como domingo. A API calcula os feriados nacionais, inclusive os móveis a partir da Páscoa, e consulta os estaduais e municipais num calendário por município, gerado do dataset [feriados-brasil](https://github.com/joaopbini/feriados-brasil).
- Na hora de pico, sem histórico nem dado ao vivo, a faixa se alarga e o app avisa.
- Quem ainda não tem viagens recebe o padrão coletivo daquele tipo de dia e horário, que não guarda trecho nem lugar.
- Chuva, visibilidade e alertas na rota entram como fatores aprendidos. O clima vem do Open-Meteo.
- A ordem das rotas sugeridas segue pesos aprendidos das suas escolhas. Os pesos cobrem tempo, distância, pedágio, rodovia, curvas, caminho conhecido, alertas e incerteza da previsão.

</details>

### Navegação

- Instruções por voz, que continuam com a tela bloqueada no Android e no iOS. O app pede só a permissão de localização "ao usar o app".
- Faixas da próxima manobra, limite de velocidade da via e aviso de excesso.
- Paradas no caminho. O recálculo ao sair da rota mantém as paradas que faltam e não volta para uma parada pulada.
- Mapa offline. O app baixa o mapa do corredor da rota em partes de até cerca de 46 MB. Se o app fechar sem rede no meio da viagem, a navegação gravada retoma na abertura seguinte.
- Modo de simulação, que percorre a rota sem gravar nada no aprendizado.

### Trânsito ao vivo, só com opt-in

Um trecho só muda a previsão de alguém quando pelo menos 3 contas distintas, no padrão, passaram por ele dentro da janela do ao vivo, sem contar a de quem pede a rota. O mapa pinta os trechos lentos, e o plano mostra quantos minutos o trânsito de agora acrescenta.

```mermaid
flowchart LR
  G["App envia o GPS<br/>a cada 15 s"] --> S[("Rastro bruto<br/>retenção padrão de 24 h")]
  G -->|"aprendizado coletivo ligado"| O[("Uma medida por<br/>trecho e por pessoa")]
  O --> Q{"Mínimo de contas na janela?<br/>3 no padrão"}
  Q -->|sim| E["Entra no ETA<br/>e pinta o mapa"]
  Q -->|não| N["Não afeta o ETA<br/>de ninguém"]
```

<details>
<summary>Prazos e limites</summary>

- O rastro bruto fica no servidor pelo prazo de retenção, com ou sem opt-in.
- A janela do ao vivo tem 15 minutos no padrão e pode ser reduzida até 5 na área de desenvolvedor. Depois dela, a medida sai do banco na leitura ou gravação seguinte, ou na limpeza de hora em hora.
- O peso de cada medida cai pela metade a cada 5 minutos.
- O mínimo de contas é configurável de 2 a 100, e o código recusa valores abaixo de 2.
- O mínimo conta contas, não pessoas. Quem cria várias contas com opt-in pode completar o mínimo sozinho e inferir a medida de outra pessoa. [`docs/privacidade.md`](docs/privacidade.md) descreve esse risco.
- Revogar o opt-in apaga na hora as medidas ao vivo da pessoa.

</details>

### Alertas da comunidade

| Tipo | Validade |
| --- | --- |
| Trânsito | 30 min |
| Acidente | 45 min |
| Perigo | 1 h |
| Polícia | 1 h |
| Alagamento | 3 h |
| Via fechada | 6 h |
| Buraco | 14 dias |
| Radar | 180 dias |

Um voto positivo renova a validade. Cada voto negativo encurta a validade em um terço do prazo do tipo, e três votos negativos a mais que os positivos tiram o alerta do mapa.

### Copiloto com IA, opcional

Pedidos em texto livre, como "ir pro trabalho passando num posto, sem pedágio, e chegar às 8:30", viram destino, paradas, restrições e horário. Antes de iniciar, um resumo explica qual rota escolher e por quê. A tela de estatísticas gera um resumo dos seus deslocamentos.

| Provedor | Chave | O pedido sai da máquina? |
| --- | --- | --- |
| Anthropic, OpenAI, OpenRouter | Do servidor ou da própria pessoa | Sim |
| Ollama | Nenhuma | Não, se o Ollama roda na mesma máquina |
| Nenhum | Nenhuma | Não. O copiloto interpreta o pedido e escolhe a rota por regras fixas |

<details>
<summary>Onde fica a chave de cada pessoa</summary>

No Android e no iOS, a chave fica no Keychain ou no Keystore. Na web, fica no armazenamento local do navegador, e a área de desenvolvedor avisa disso. A chave vai só nas chamadas de IA, e a API não a grava em banco nem em log.

</details>

### Dados sob seu controle

- O aparelho se identifica com um token aleatório de 256 bits. O servidor guarda só o hash SHA-256.
- Em Ajustes > Privacidade, "Exportar meus dados" gera um JSON com tudo o que o servidor tem ligado a você, e "Apagar meus dados do servidor" apaga, como pede o art. 18 da LGPD. Depois da exclusão, ficam só os alertas que você criou, sem autor, até expirarem, e o `user_id` numa lista de ids apagados, para que um backup do app não volte a usá-lo. Os detalhes estão em [`docs/privacidade.md`](docs/privacidade.md).
- Ajustes lista os aparelhos conectados e revoga qualquer um deles, menos o último ativo. Para sair do último, apague seus dados.

### Área de desenvolvedor

Sete toques na versão, em Ajustes > Sobre, abrem a área de desenvolvedor. Na primeira subida, a API escreve no log um código de ativação de uso único. Com ele e um autenticador TOTP, quem opera o servidor muda limites, como o mínimo de contas do trânsito ao vivo, sem reiniciar a API. Cada mudança fica num registro com o valor antigo e o novo.

## Gratuito e aberto

O Wayboo é software livre sob a [AGPL-3.0](LICENSE). Quem oferece uma versão modificada como serviço de rede precisa disponibilizar o código dessa versão aos usuários dela.

> [!IMPORTANT]
> Os compromissos do projeto são estes:
>
> - A versão self-host é gratuita e vai continuar gratuita.
> - O self-host roda o mesmo código que uma futura nuvem do projeto. Ficam fora do repositório só as partes necessárias exclusivamente para operar essa nuvem.
> - Se o projeto cobrar algum dia, a cobrança será pela infraestrutura que ele hospeda, nunca pelo software.
>
> Não há preço, plano nem data definidos.

A governança que sustenta esses compromissos está em [`GOVERNANCE.md`](GOVERNANCE.md).

## Começar

### Desenvolvimento

É preciso ter o [Bun](https://bun.sh) 1.3.6 e o Node.js 24, a mesma versão da imagem Docker da API.

```sh
bun install
cp .env.example .env   # opcional: sem chave de IA, o copiloto usa regras fixas
bun run api            # API em http://localhost:8787
bun run web            # app web em http://localhost:8081, em outro terminal
```

Sem configuração, a API usa os servidores públicos do Valhalla e do Photon e grava num SQLite em `apps/api/wayboo.db`. O `.env.example` explica cada variável e diz quais seções preencher em cada cenário.

> [!NOTE]
> No Android e no iOS, o app usa módulos nativos que o Expo Go não traz, como o MapLibre. É preciso um development build, local ou pelo EAS. O passo a passo está em [`apps/mobile/README.md`](apps/mobile/README.md).

| Comando | O que faz |
| --- | --- |
| `bun run typecheck` | Roda o TypeScript nos três pacotes |
| `bun run test` | Roda o Vitest nos três pacotes |
| `bun run seed --user <id>` | Cria 20 dias de trajetos casa-trabalho sintéticos para um usuário |
| `bun run simulate-live --api <url> --from <lat,lon> --to <lat,lon>` | Simula motoristas para testar o trânsito ao vivo |

As opções do `simulate-live` e a limpeza dos usuários que ele cria estão em [`docs/self-host.md`](docs/self-host.md#trânsito-ao-vivo-simulado).

### Self-host

O `docker-compose.yml` sobe tudo atrás de um gateway Caddy numa porta só.

```mermaid
flowchart LR
  App["App"] -->|"porta 8080"| GW["Caddy"]
  GW -->|"/"| API["API"]
  GW -->|"/tiles"| T["PMTiles<br/>gerado pelo Planetiler"]
  GW -->|"/map"| A["Estilos, fontes<br/>e sprites"]
  API --> V["Valhalla<br/>rotas"]
  API --> P["Photon<br/>busca"]
  API --> DB[("SQLite")]
  API -.->|"opcional"| W["Open-Meteo<br/>clima"]
```

Na primeira subida, o compose baixa o extrato do OpenStreetMap, gera os tiles e o grafo de rotas. Depois disso, só a consulta de clima sai da máquina. A IA também sai, se você configurar um provedor remoto em vez do Ollama. Com HTTPS num domínio, o Caddy faz ainda uma chamada externa periódica para renovar o certificado.

```sh
cp .env.example .env   # ajuste PUBLIC_URL, OSM_EXTRACT_URL e PHOTON_REGION
docker compose up -d --build
curl http://localhost:8080/health
```

> [!TIP]
> A região padrão é Andorra, que é pequena e serve para testar. Requisitos de disco e memória por região, HTTPS, Ollama na mesma máquina e atualização dos dados estão em [`docs/self-host.md`](docs/self-host.md).

## Privacidade

[`docs/privacidade.md`](docs/privacidade.md) lista cada tabela do banco, o que ela guarda, para quê e por quanto tempo. Os prazos principais:

| Dado | Quando sai do banco |
| --- | --- |
| Rastro GPS bruto | Na primeira limpeza depois de `GPS_RETENTION_HOURS` horas do fim da viagem. O padrão é 24, e `0` apaga na rodada seguinte. Uma viagem nunca encerrada conta como abandonada 24 horas depois do último envio, ou depois do prazo, se ele for maior |
| Medida do trânsito ao vivo, só com opt-in | Depois do fim da janela do ao vivo, de 15 minutos no padrão, na leitura ou gravação seguinte ou na limpeza horária. Revogar o opt-in apaga na hora |
| Alertas que você criou | Saem do mapa ao expirar. A linha e os votos saem `GPS_RETENTION_HOURS` horas depois |
| Histórico de viagens, tempos aprendidos e lugares | Quando você apaga, em Ajustes > Privacidade |

A limpeza roda ao subir a API e a cada hora. O agregado coletivo recebe só a duração relativa de cada trecho, com tipo de dia e faixa de 30 minutos. Não recebe rastro, lugar nem `user_id`.

<details>
<summary>O que vai para serviços externos fora do self-host</summary>

| Serviço | O que recebe |
| --- | --- |
| Roteador (Valhalla) | Origem, paradas e destino exatos |
| Clima (Open-Meteo) | Origem arredondada para cerca de 110 m |
| Busca por texto (Photon) | O texto buscado e sua posição arredondada para cerca de 1 km |
| Busca reversa (Photon) | A coordenada que o app envia, sem arredondar |

Nenhum desses envios identifica o usuário. A lista completa está em [`docs/privacidade.md`](docs/privacidade.md).

</details>

## Arquitetura

O repositório é um monorepo com workspaces do Bun, todo em TypeScript.

| Pasta | O que tem | Stack |
| --- | --- | --- |
| `apps/mobile` | App para Android, iOS e web | Expo SDK 58, Expo Router, React Native 0.88, MapLibre, Zustand |
| `apps/api` | API, aprendizado por usuário e coletivo, copiloto | Fastify 5, SQLite (`node:sqlite`), Zod, SDKs da Anthropic e da OpenAI |
| `packages/core` | Modelo de ETA, navegação, faixas, velocidade e tipos compartilhados | TypeScript puro, só depende de Zod |
| `selfhost` | Configuração do gateway | Caddy |

Mapa e busca vêm do OpenStreetMap, com estilos do OpenFreeMap, rotas do Valhalla e endereços do Photon.

## Como contribuir

Abra uma [issue](https://github.com/caiorg/wayboo/issues) para bug ou proposta. O passo a passo de um PR e o DCO estão em [`CONTRIBUTING.md`](CONTRIBUTING.md). A licença das contribuições e quem decide no projeto estão em [`GOVERNANCE.md`](GOVERNANCE.md).

Antes de abrir um PR, rode o mesmo que o CI:

```sh
bun run typecheck
bun run test
bun test ./.github/scripts
cd apps/mobile && bunx expo export --platform web
```

- Use [Conventional Commits](https://www.conventionalcommits.org/pt-br/) em português, com o pacote como escopo, por exemplo `fix(mobile): ...` ou `feat(api): ...`. O mesmo vale para o título do PR.
- Assine cada commit com `git commit -s`. O projeto usa o DCO, sem CLA, e o check `DCO` falha o PR se algum commit não tiver `Signed-off-by` com o email do autor.
- O CodeRabbit revisa todo PR em português. Em `apps/api`, ele confere se algum dado de localização é coletado, logado ou guardado além do necessário. Em `packages/core/src/learning`, confere a estatística do modelo de ETA.
- Os textos da interface e a documentação são em português.
- Em PRs abertos a partir de uma branch deste repositório, cada item da seção `## Pendências` do corpo vira uma issue no merge. O formato está em [`.github/scripts/pendencias.ts`](.github/scripts/pendencias.ts).

> [!WARNING]
> Screenshots e outras imagens de PR vão para a branch órfã `assets/pr-screenshots`, nunca para a `main`. No PR, linke cada imagem pela URL raw dessa branch, por exemplo `https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/<pasta>/<arquivo>.png`.

## Licença

[GNU Affero General Public License v3.0](LICENSE).
