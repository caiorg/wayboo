# Wayboo

[English](README.en-US.md) · Português

[![CI](https://github.com/caiorg/wayboo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/caiorg/wayboo/actions/workflows/ci.yml)
[![Licença: AGPL-3.0](https://img.shields.io/github/license/caiorg/wayboo)](LICENSE)

O Wayboo é um app de navegação para Android, iOS e web. Ele mede quanto tempo você leva em cada trecho de rua, separa por dia útil, sábado ou domingo e por faixa de 30 minutos, e usa essas medidas na previsão de chegada da próxima viagem.

Para navegar, o app precisa mandar sua posição a um servidor. No Wayboo, esse servidor pode ser uma máquina sua, com um `docker compose up`. O servidor não guarda nome, e-mail nem telefone e entrega ou apaga todos os seus dados com um toque em Ajustes. No padrão, o rastro GPS sai do banco na primeira rodada de limpeza depois de 24 horas do fim da viagem. A limpeza roda a cada hora, e quem opera o servidor muda o prazo em `GPS_RETENTION_HOURS`.

<p align="center">
  <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-112/ao-vivo-light-pixel5.png" width="260" alt="Plano de rota com resumo do copiloto, trânsito ao vivo e duas rotas comparadas">
  <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-87/nav-393.png" width="260" alt="Navegação com instrução de manobra, próxima manobra e chegada prevista">
  <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-63-64/alertas.png" width="260" alt="Mapa com alertas da comunidade agrupados">
</p>

O build web do app está publicado em [wayboo.vercel.app](https://wayboo.vercel.app).

## O que já funciona

### Previsão de chegada que aprende

- O roteador (Valhalla) dá o tempo de cada trecho sem trânsito. O Wayboo aprende a razão entre o tempo medido e esse valor, por trecho, tipo de dia e faixa de 30 minutos, e dá menos peso às medidas antigas.
- Feriado conta como domingo. A API calcula os feriados nacionais, inclusive os móveis a partir da Páscoa, e consulta os estaduais e municipais num calendário de feriados por município, gerado do dataset [feriados-brasil](https://github.com/joaopbini/feriados-brasil).
- A previsão vem com faixa de incerteza, por exemplo "11 min (entre 8 min e 15 min)". Na hora de pico, sem histórico nem dado ao vivo, a faixa se alarga e o app avisa.
- Quem ainda não tem viagens recebe o padrão coletivo daquele tipo de dia e horário, que não guarda trecho nem lugar.
- Chuva, visibilidade e alertas na rota entram como fatores aprendidos. O clima vem do Open-Meteo.
- A ordem das rotas sugeridas segue pesos aprendidos das suas escolhas. Os pesos cobrem tempo, distância, pedágio, rodovia, curvas, caminho conhecido, alertas e incerteza da previsão.

### Navegação

- Instruções por voz, que continuam com a tela bloqueada no Android e no iOS. O app pede só a permissão de localização "ao usar o app".
- Faixas da próxima manobra, limite de velocidade da via e aviso de excesso.
- Paradas no caminho. O recálculo ao sair da rota mantém as paradas que faltam e não volta para uma parada pulada.
- Mapa offline. O app baixa o mapa do corredor da rota em partes de até cerca de 46 MB. Se o app fechar sem rede no meio da viagem, a navegação gravada retoma na abertura seguinte.
- Modo de simulação, que percorre a rota sem gravar nada no aprendizado.

### Trânsito ao vivo, só com opt-in

Durante a viagem, o app envia o GPS a cada 15 segundos, e o rastro fica no servidor pelo prazo de retenção. Com o aprendizado coletivo ligado, a API também guarda a medida de cada trecho terminado, uma por pessoa. A medida conta no ETA durante a janela do ao vivo, que tem 15 minutos no padrão e pode ser reduzida até 5 na área de desenvolvedor. Depois, ela sai do banco na leitura ou gravação seguinte, ou na limpeza de hora em hora. Um trecho só afeta o ETA de alguém quando pelo menos 3 pessoas distintas passaram por ele dentro da janela, sem contar quem pede a rota. O peso de cada medida cai pela metade a cada 5 minutos. O mínimo é configurável de 2 a 100, e o código recusa valores abaixo de 2. O mapa pinta os trechos lentos, e o plano mostra quantos minutos o trânsito de agora acrescenta.

### Alertas da comunidade

Há oito tipos de alerta: acidente, trânsito, perigo, buraco, polícia, radar, via fechada e alagamento. Cada tipo tem validade própria, de 30 minutos para trânsito a 180 dias para radar. Um voto positivo renova a validade, e três votos negativos a mais que os positivos tiram o alerta do mapa.

### Copiloto com IA, opcional

- Pedidos em texto livre, como "ir pro trabalho passando num posto, sem pedágio, e chegar às 8:30", viram destino, paradas, restrições e horário.
- Antes de iniciar, um resumo explica qual rota escolher e por quê. A tela de estatísticas gera um resumo dos seus deslocamentos.
- O servidor pode usar Anthropic, OpenAI, OpenRouter ou um modelo local no Ollama, sem chave e sem serviço externo.
- Cada pessoa pode usar a própria chave da Anthropic, da OpenAI ou do OpenRouter. No Android e no iOS, a chave fica no Keychain ou no Keystore. Na web, fica no armazenamento local do navegador, e a área de desenvolvedor avisa disso. A chave vai só nas chamadas de IA, e a API não a grava em banco nem em log.
- Sem nenhuma IA configurada, o copiloto interpreta o pedido e escolhe a rota por regras fixas.

### Dados sob seu controle

- O aparelho se identifica com um token aleatório de 256 bits. O servidor guarda só o hash SHA-256.
- Em Ajustes > Privacidade, "Exportar meus dados" gera um JSON com tudo o que o servidor tem ligado a você, e "Apagar meus dados do servidor" apaga, como pede o art. 18 da LGPD.
- Ajustes lista os aparelhos conectados e revoga qualquer um deles.

### Área de desenvolvedor

Sete toques na versão, em Ajustes > Sobre, abrem a área de desenvolvedor. Na primeira subida, a API escreve no log um código de ativação de uso único. Com ele e um autenticador TOTP, quem opera o servidor muda limites, como o mínimo de pessoas do trânsito ao vivo, sem reiniciar a API. Cada mudança fica num registro com o valor antigo e o novo.

## Gratuito e aberto

O Wayboo é software livre sob a [AGPL-3.0](LICENSE). Quem oferece uma versão modificada como serviço de rede precisa disponibilizar o código dessa versão aos usuários dela.

Os compromissos do projeto são estes:

- A versão self-host é gratuita e vai continuar gratuita.
- O self-host roda o mesmo código que uma futura nuvem do projeto. Ficam fora do repositório só as partes necessárias exclusivamente para operar essa nuvem.
- Se o projeto cobrar algum dia, a cobrança será pela infraestrutura que ele hospeda, nunca pelo software.

Não há preço, plano nem data definidos.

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

No Android e no iOS, o app usa módulos nativos que o Expo Go não traz, como o MapLibre. É preciso um development build, local ou pelo EAS. O passo a passo está em [`apps/mobile/README.md`](apps/mobile/README.md).

Outros comandos:

```sh
bun run typecheck                    # TypeScript nos três pacotes
bun run test                         # Vitest nos três pacotes
bun run seed --user <id>             # 20 dias de trajetos casa-trabalho sintéticos para um usuário
bun run simulate-live --api <url> --from <lat,lon> --to <lat,lon>
                                     # motoristas sintéticos para testar o trânsito ao vivo
```

As opções do `simulate-live` e a limpeza dos usuários que ele cria estão em [`docs/self-host.md`](docs/self-host.md#trânsito-ao-vivo-simulado).

### Self-host

O `docker-compose.yml` sobe a API, o roteamento (Valhalla), a busca (Photon), os tiles do mapa (PMTiles gerado pelo Planetiler) e um gateway Caddy numa porta só. Depois do preparo inicial, só a consulta de clima sai da máquina, e ela é opcional. A IA também sai, se você configurar um provedor remoto em vez do Ollama.

```sh
cp .env.example .env   # ajuste PUBLIC_URL, OSM_EXTRACT_URL e PHOTON_REGION
docker compose up -d --build
curl http://localhost:8080/health
```

O padrão é Andorra, que é pequena e serve para testar. Requisitos de disco e memória por região, HTTPS, Ollama na mesma máquina e atualização dos dados estão em [`docs/self-host.md`](docs/self-host.md).

## Privacidade

[`docs/privacidade.md`](docs/privacidade.md) lista cada tabela do banco, o que ela guarda, para quê e por quanto tempo, além do que vai para serviços externos. Alguns pontos:

- O rastro GPS bruto sai do banco na primeira rodada de limpeza depois de passadas `GPS_RETENTION_HOURS` horas do fim da viagem. A limpeza roda ao subir a API e a cada hora. O padrão é 24, e `0` apaga na rodada seguinte.
- O agregado coletivo recebe só a duração relativa de cada trecho, com tipo de dia e faixa de 30 minutos. Não recebe rastro, lugar nem `user_id`.
- Fora do self-host, o roteador recebe origem e destino exatos, e a busca recebe o texto buscado com sua posição arredondada para cerca de 1 km. Nenhum desses envios identifica o usuário.

## Arquitetura

O repositório é um monorepo com workspaces do Bun, todo em TypeScript.

| Pasta | O que tem | Stack |
| --- | --- | --- |
| `apps/mobile` | App para Android, iOS e web | Expo SDK 58, Expo Router, React Native 0.88, MapLibre, Zustand |
| `apps/api` | API, aprendizado por usuário e coletivo, copiloto | Fastify 5, SQLite (`node:sqlite`), Zod, SDKs da Anthropic e da OpenAI |
| `packages/core` | Modelo de ETA, navegação, faixas, velocidade e tipos compartilhados | TypeScript puro, só depende de Zod |
| `selfhost` | Configuração do gateway | Caddy |

Mapa e busca vêm do OpenStreetMap: estilos do OpenFreeMap, rotas do Valhalla e endereços do Photon. O CI roda typecheck, testes e o build web em todo PR.

## Como contribuir

- Abra uma [issue](https://github.com/caiorg/wayboo/issues) para bug ou proposta.
- Use [Conventional Commits](https://www.conventionalcommits.org/pt-br/) em português, com o pacote como escopo, por exemplo `fix(mobile): ...` ou `feat(api): ...`. O mesmo vale para o título do PR.
- O PR precisa passar no CI: `bun run typecheck`, `bun run test`, `bun test ./.github/scripts` e o build web (`bunx expo export --platform web` em `apps/mobile`).
- O CodeRabbit revisa todo PR em português. Em `apps/api`, ele confere se algum dado de localização é coletado, logado ou guardado além do necessário. Em `packages/core/src/learning`, confere a estatística do modelo de ETA.
- Os textos da interface e a documentação são em português.
- Screenshots e outras imagens de PR vão para a branch órfã `assets/pr-screenshots`, nunca para a `main`. No PR, linke cada imagem pela URL raw dessa branch, por exemplo `https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/<pasta>/<arquivo>.png`.
- Em PRs abertos a partir de uma branch deste repositório, cada item da seção `## Pendências` do corpo vira uma issue no merge. O formato está em [`.github/scripts/pendencias.ts`](.github/scripts/pendencias.ts).

## Licença

[GNU Affero General Public License v3.0](LICENSE).
