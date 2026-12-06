# O que o servidor guarda e por quanto tempo

Este documento lista os dados que a API do Wayboo (`apps/api`) grava no SQLite (`DB_PATH`), o motivo e o prazo. O schema está em `apps/api/src/db.ts`.

## Identificação

O app gera um token aleatório de 256 bits e o registra em `POST /auth/device`. O servidor guarda só o hash SHA-256 do token (`devices`), ligado a um `user_id` aleatório. Não há nome, e-mail ou telefone.

Cada linha de `devices` tem também um id público, a data do registro, o último uso (gravado no máximo uma vez por hora) e a data da revogação. Não há modelo nem nome do aparelho.

- `GET /devices` lista os aparelhos ativos do usuário e marca o que fez a chamada.
- `DELETE /devices/:id` revoga outro aparelho, e `POST /auth/logout` revoga o próprio token. O token revogado recebe 401 e não volta a ser registrado.
- O servidor recusa revogar o último aparelho ativo (409). Sem login, ninguém mais conseguiria exportar nem apagar os dados. Para sair dele, use `DELETE /me`.
- A linha revogada fica até `DELETE /me`, para o token e o `user_id` não serem reaproveitados num registro novo.

### Segundo aparelho

Um aparelho novo entra no mesmo usuário por um código de pareamento, sem e-mail. No app, ficam em Ajustes > Aparelhos conectados: "Conectar outro aparelho" gera o código e o QR, e "Entrar com código" recebe o código no aparelho novo.

- `POST /devices/pairing-code`, autenticado, gera um código de 8 letras e números (cerca de 40 bits), válido por 5 minutos e por um uso. A tabela `pairing_codes` guarda só o hash SHA-256 do código, o `user_id`, a criação, o vencimento e o hash do token que o usou. Cada usuário tem no máximo um código: gerar outro apaga o anterior. O código vencido sai no próximo código gerado ou usado e na rodada de limpeza. `DELETE /me` apaga o código pendente.
- `POST /auth/pair` recebe o código e o token que o aparelho novo gerou, e registra esse token no usuário do código. Repetir com o mesmo código e o mesmo token devolve o mesmo usuário enquanto o código vale, para uma resposta perdida não deixar o aparelho de fora. Outro token com o mesmo código recebe 403.
- O código não aparece no log nem nas respostas de erro.
- Contra força bruta, a API aceita 10 tentativas de usar código por IP e 300 no total a cada 15 minutos, e cada usuário gera até 10 códigos nesse prazo. Acima disso, responde 429.

Os dados do aparelho novo não se misturam aos do usuário do código. O app manda também o token que o aparelho novo já usava:

- Se esse token era o único aparelho ativo do usuário dele, o servidor apaga os dados desse usuário como em `DELETE /me`, na mesma transação do pareamento. Sem isso, eles ficariam no servidor sem nenhum token que os exporte ou apague.
- Se o usuário antigo tem outros aparelhos ativos, o servidor só revoga esse token, e os dados continuam com os outros aparelhos.
- Se o aparelho já está no usuário do código, a API responde 409 e não gasta o código.

Depois do pareamento, os dois aparelhos aparecem em `GET /devices`, e um revoga o outro por `DELETE /devices/:id`.

## Dados por usuário

| Tabela | O que tem | Para quê | Prazo |
| --- | --- | --- | --- |
| `samples` | Rastro GPS bruto: horário, latitude, longitude, velocidade, rumo e precisão de cada ponto | Medir quanto cada trecho demorou ao encerrar a viagem | Apagado `GPS_RETENTION_HOURS` horas depois do fim da viagem (padrão 24). Viagem nunca encerrada conta como abandonada 24 horas (ou o prazo, se maior) depois do último envio de amostras, pelo relógio do servidor. Sem nenhum envio, o prazo conta do início da viagem |
| `plans` | Pedido de rota: origem, destino, rotas sugeridas com geometria e contexto, e o estado e o município da origem usados para os feriados regionais | Iniciar a viagem e gerar o resumo do copiloto | Sem viagem: `GPS_RETENTION_HOURS` horas depois de criado, na rodada de limpeza; cada plano novo também apaga os sem viagem com mais de 2 dias. Com viagem: o mesmo prazo do rastro GPS |
| `trips`, `trip_legs` | Resumo da viagem: início, fim, duração prevista e real, distância, lugares de origem e destino, erro da previsão | Histórico, estatísticas em `GET /insights` e tempo médio de rotinas | Até o usuário apagar |
| `stats` | Tempo aprendido por trecho de rua, padrão geral por tipo de dia e faixa de 30 minutos, contexto e par origem-destino (média com decaimento) | Prever o tempo das próximas viagens | Até o usuário apagar |
| `anomalies` | Trecho, momento, tempo esperado e observado quando a diferença foi grande | Registro; hoje só a contagem aparece no fim da viagem | Até o usuário apagar |
| `places` | Lugares frequentes (coordenada, nome dado pelo usuário, se é casa ou trabalho, contagem de visitas) | Sugerir destinos e reconhecer rotinas | Até o usuário apagar |
| `routines` | Histograma de horários de saída por origem, destino e tipo de dia | Sugestões de saída | Até o usuário apagar |
| `routine_routes` | Rotas sugeridas para cada rotina, com os pontos de origem e destino pedidos | Reaproveitar a rota habitual em `/suggestions` sem chamar o roteador | Vence em `SUGGESTION_ROUTE_MAX_AGE_MIN` (padrão 24 horas) e sai na rodada de limpeza seguinte (a cada hora) ou antes, na próxima consulta de sugestões de qualquer usuário |
| `prefs` | Pesos aprendidos das escolhas de rota (tempo, distância, pedágio, rodovia, curvas, familiaridade) | Ordenar as rotas sugeridas | Até o usuário apagar |
| `privacy` | Opt-in do aprendizado coletivo | Decidir se a viagem soma ao agregado | Até o usuário apagar |
| `live_obs` | Só com o opt-in: a última medida do usuário em cada trecho (chave do trecho, log da razão entre o tempo medido e o do roteador, instante em que saiu do trecho) | Trânsito ao vivo no ETA de todos os usuários | Fim da janela do ao vivo depois do instante da medida: 15 minutos, ou menos se um desenvolvedor reduzir a janela (mínimo 5). Sai na gravação ou leitura seguinte e na rodada de limpeza. Revogar o opt-in apaga as do usuário na hora |
| `alerts` | Alertas que o usuário criou (tipo, coordenada, horário) | Mostrar o alerta para a comunidade | Some do mapa ao expirar (30 min a 180 dias, conforme o tipo); a linha e os votos saem `GPS_RETENTION_HOURS` horas depois |
| `alert_votes` | Voto do usuário em alertas de outros | Impedir voto repetido | Até o usuário apagar |
| `developers` | Só para contas com o papel de desenvolvedor: data, quem deu o papel, a semente do TOTP e o último passo usado | Liberar a área de desenvolvedor e conferir o código do autenticador | Até o papel ser tirado ou o usuário apagar. Quando quem deu o papel apaga a conta, o id dele vira `'*'` em `granted_by` |
| `pairing_codes` | Código de pareamento pendente: hash do código, criação, vencimento e hash do token que o usou | Deixar um aparelho novo entrar no usuário | 5 minutos. Sai no próximo código gerado ou usado e na rodada de limpeza. Gerar outro código apaga o anterior |
| `admin_log` | Mudanças feitas na área de desenvolvedor: conta que mudou, data, ajuste ou conta alterada, valor antigo e novo | Registro de mudanças | Sem prazo. Ao apagar os dados, o id do usuário vira `'*'` nas linhas dele, e a mudança continua no registro |

## Localização com a tela bloqueada

No Android e no iOS, a navegação real continua com a tela bloqueada. A chave fica em Ajustes > Navegação > "Continuar com a tela bloqueada" e vem ligada. O app usa só a permissão de localização "ao usar o app" e não pede acesso "sempre".

- O GPS em segundo plano começa ao iniciar a navegação e para ao chegar, ao encerrar ou ao fechar o app. A simulação não o usa. Na abertura, o app desliga o que uma sessão encerrada no meio da viagem tenha deixado ligado.
- No Android, uma notificação fica visível até o fim da viagem com o título "Navegando para <destino>", que aparece também na tela bloqueada. No iOS, o sistema mostra o indicador azul de localização na barra de status.
- Os pontos recebidos com a tela bloqueada entram no mesmo rastro de `samples`, com o mesmo prazo. Nada é gravado fora de uma navegação.

## Dados agregados

Com o opt-in de `PUT /privacy` ligado, a viagem soma ao usuário agregado (`user_id = '*'` em `stats`) só a duração relativa de cada trecho, com o tipo de dia e a faixa de 30 minutos, e o efeito do contexto (chuva, visibilidade, alertas) no tempo total. A mesma duração relativa entra também no padrão geral daquele tipo de dia e faixa (chave `g|dia|faixa`), sem trecho nem lugar. É ele que dá o ETA de pico a quem ainda não tem viagens. A data vai sem horário. Não vai rastro, lugar nem `user_id`, então essa contribuição não pode ser separada depois e continua no agregado mesmo após o usuário apagar os dados.

## Trânsito ao vivo

Com o opt-in, a cada envio de amostras (a cada 15 s durante a viagem) a API mede os trechos que o usuário terminou nos últimos 15 minutos e grava em `live_obs` só a medida de cada trecho, uma por usuário. Os pontos GPS não entram nessa tabela, mas a chave do trecho é uma sequência de células de cerca de 150 m. Por isso, as linhas de um mesmo usuário formam um trajeto aproximado dos últimos 15 minutos até saírem.

No ETA, um trecho usa essas medidas só se pelo menos `LIVE_TRAFFIC_MIN_USERS` usuários distintos (padrão 3) passaram por ele nos últimos 15 minutos, sem contar quem pede a rota. Um desenvolvedor pode mudar o mínimo e encurtar a janela pela área de desenvolvedor (`docs/self-host.md`), mas o código fixa os pisos: o mínimo nunca fica abaixo de 2, a janela nunca passa de 15 minutos, e quem pede a rota continua fora da contagem e da média. A API recusa valores fora desses limites e ignora um valor fora deles gravado direto no banco. A medida de quem pede também fica fora da média. Abaixo do mínimo, a medida não afeta a resposta de ninguém. Cada usuário conta uma vez, e o `user_id` só serve para essa contagem. A API nunca o devolve, e a resposta mostra só o tempo previsto e o fator "Trânsito agora", que também vai para o provedor de IA do copiloto, se houver um configurado. Com o mínimo atingido, o ETA usa a média das medidas. O peso de cada uma cai pela metade a cada 5 minutos.

O piso é 2 porque a medida de quem pede fica fora: com 1, a resposta mostraria a medida de uma única pessoa. Com 2, quem pede lê a média de duas pessoas, então baixar de 3 só serve em servidor de teste.

O mínimo conta contas, não pessoas. Quem cria várias contas com opt-in e envia rastros falsos pode completar o mínimo sozinho e inferir a medida de outra pessoa, ou deixar um trecho com ETA mais lento. O `bun run simulate-live` faz isso de propósito, para testar a camada ao vivo (ver [`docs/self-host.md`](self-host.md#trânsito-ao-vivo-simulado)). A API ainda não exige histórico da conta para que ela entre na contagem.

## Área de desenvolvedor

A área de desenvolvedor do app mostra limites do servidor só a contas com o papel de desenvolvedor (`docs/self-host.md`). O papel e o registro de mudanças ficam em `developers` e `admin_log`, na tabela acima. Os ajustes ficam em `server_settings`, só chave, valor e data, sem conta.

- A semente do TOTP sai do servidor uma vez, na resposta do cadastro do autenticador, para o app montar o QR. Ela não vai para o log nem para `GET /me/export`.
- O código de ativação é o único segredo que a API escreve no log, ao subir sem nenhum desenvolvedor. O banco guarda só o hash, e o código deixa de valer ao ser usado ou na subida seguinte.

## O que vai para serviços externos

Ao planejar uma rota, a API manda dados de localização a serviços de terceiros, sem identificar o usuário. Cada URL é configurável, e no self-host (`docs/self-host.md`) o roteador e a busca rodam na própria máquina.

| Serviço | Padrão | O que recebe |
| --- | --- | --- |
| Roteador (`VALHALLA_URL`) | `valhalla1.openstreetmap.de` | Origem, paradas e destino exatos |
| Clima (`OPEN_METEO_URL`) | `api.open-meteo.com` | Origem com 3 casas decimais (cerca de 110 m) |
| Busca (`PHOTON_URL`), feriados regionais | `photon.komoot.io` | Centro da célula geohash de cerca de 1,2 × 0,6 km da origem, no máximo uma vez por célula a cada 7 dias, só em fuso do Brasil. `REGIONAL_HOLIDAYS=off` desliga |
| Busca (`PHOTON_URL`), `/geocode` | `photon.komoot.io` | O texto buscado e a posição do usuário com 2 casas decimais (cerca de 1 km). A busca com posição faz duas consultas em paralelo: uma restrita à região e outra ampla |
| Busca (`PHOTON_URL`), `/reverse` | `photon.komoot.io` | A coordenada que o app envia |
| Busca (`PHOTON_URL`), país do copiloto | `photon.komoot.io` | Centro da célula geohash de cerca de 4,9 × 4,9 km da origem. Só quando o destino achado fica a mais de 100 km. A resposta fica em cache por 24 h; pedidos simultâneos na mesma célula ou depois de uma falha consultam de novo. A busca do mesmo pedido já mandou a origem com 2 casas decimais ao mesmo serviço |

Nenhum desses envios pede consentimento separado no app. A decisão de exigir opt-in para eles está em aberto.

## Chave de IA do usuário (BYOK)

O usuário pode usar a própria chave da Anthropic, da OpenAI ou do OpenRouter em vez do provedor do servidor.

- O app guarda a chave no aparelho, no secure store (Keychain no iOS, Keystore no Android), presa a este aparelho e fora dos ajustes. Na web não há secure store: a chave fica no armazenamento local do navegador, e a área de desenvolvedor do app avisa disso.
- O app só manda a chave por HTTPS (HTTP apenas em loopback) e só se o usuário escolheu um provedor na área de desenvolvedor.
- A chave vai por requisição, só nas chamadas de IA (`POST /plan/:id/brief`, `POST /assistant`, `POST /insights/narrative`), nos cabeçalhos `x-ai-provider`, `x-ai-model` e `x-ai-key`. Sem nenhum deles, vale o provedor do servidor. Com algum ausente, vazio ou inválido, a API responde 400 sem repetir os valores.
- A API cria o cliente do provedor na requisição e descarta a chave ao responder. Ela não grava a chave em banco, e por isso a chave não aparece em `GET /me/export`.
- O log não registra cabeçalhos, e o `redact` do logger cobre `x-ai-key` e `authorization`. Quando o provedor falha, o log leva só a classe do erro e o status HTTP, porque a mensagem da OpenAI ecoa parte da chave.
- Chave recusada (401), sem permissão (403), sem crédito (402) ou modelo inexistente (404) viram um 422 com mensagem da própria API, sem o texto do provedor. Outras falhas caem nas regras, como sem IA, e nunca na chave do servidor.
- A chave só vai para o endpoint oficial de cada provedor (`api.anthropic.com`, `api.openai.com`, `openrouter.ai`) e não segue redirecionamento (`redirect: 'error'`). Nessas chamadas, a API ignora `AI_BASE_URL`, `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` e as credenciais do servidor, e tira os cabeçalhos de `ANTHROPIC_CUSTOM_HEADERS` e `OPENAI_CUSTOM_HEADERS`. O log dos SDKs fica desligado, mesmo com `ANTHROPIC_LOG` ou `OPENAI_LOG` em `debug`.
- Cada usuário faz até 20 chamadas com a própria chave por minuto, e cada IP (IPv6 por /64) até 60. Sem esse limite, a API serviria para testar chaves alheias.

## Direitos do titular (LGPD, art. 18)

- `GET /me/export` devolve em JSON todas as linhas das tabelas acima ligadas ao usuário autenticado e os aparelhos (id, registro, último uso e revogação), sem o hash do token. De `developers`, vão a data, quem deu o papel e a data da confirmação do autenticador, sem a semente do TOTP.
- `DELETE /me` apaga todas essas linhas, inclusive o registro do aparelho, e o token deixa de valer. Alertas criados pelo usuário continuam visíveis para a comunidade até expirar, mas sem autor (`reporter = '*'`). A contagem de votos dos alertas de outras pessoas não muda. O `user_id` apagado fica em `deleted_users`, só o id e sem data, para que `POST /auth/device` não o adote de novo como `legacyUserId`. Assim, um aparelho restaurado de backup recebe outro id. Pelo mesmo registro, um plano ou rota de rotina de um pedido que começou antes da exclusão não é gravado, mesmo depois de reiniciar o servidor. Esse registro não tem prazo, porque um backup do app pode voltar a qualquer momento. Ele também não entra em `GET /me/export`, porque não há mais token que dê acesso a esse id.
- No app, Ajustes > Privacidade tem os botões para exportar e para apagar os dados. A exportação baixa o JSON na web e, no Android e no iOS, abre a folha de compartilhamento do sistema.

## Configuração

`GPS_RETENTION_HOURS` define o prazo do rastro GPS, dos planos e dos alertas expirados (padrão `24`, que também vale para valor vazio; `0` apaga na próxima rodada). Valor não numérico ou negativo impede o servidor de subir. A rotina roda ao subir o servidor e a cada hora (`apps/api/src/server.ts`) e também apaga as rotas de `routine_routes` vencidas.
