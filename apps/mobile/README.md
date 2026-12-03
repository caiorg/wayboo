# Wayboo mobile

App Expo (SDK 58) com Expo Router. Na web, roda com `bun run web` na raiz. No Android e no iOS, o app usa módulos nativos que o Expo Go não traz (MapLibre, `expo-secure-store`, `expo-file-system`, `expo-sharing`), então precisa de um development build.

Os comandos abaixo rodam em `apps/mobile`. As pastas `ios/` e `android/` são geradas pelo `expo prebuild` e ficam fora do git. Mudanças nativas vão em `app.json` e nos config plugins.

## Development build

O development build é o app com `expo-dev-client`. Ele instala uma vez e carrega o JavaScript do Metro da sua máquina, como o Expo Go. Gere um build novo quando mudar dependência nativa, plugin ou `app.json`. Mudança só de JavaScript não pede build novo. O `expo run:*` só roda o prebuild quando `ios/` ou `android/` não existem. Depois de mudar `app.json` ou plugin, rode `bunx expo prebuild` antes do build local para recriar essas pastas. O EAS gera as pastas a cada build.

### Local

Pré-requisitos (versões do [SDK 58](https://docs.expo.dev/versions/v58.0.0/)):

- iOS: macOS com Xcode 26.4 ou mais novo e CocoaPods (`brew install cocoapods`). Se `xcode-select -p` apontar para as Command Line Tools, rode `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer` ou exporte `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.
- Android: JDK 17 (`brew install --cask zulu@17`), Android Studio com o Android SDK e `ANDROID_HOME` configurado. Veja o [guia de ambiente](https://docs.expo.dev/get-started/set-up-your-environment/).

```bash
bunx expo run:ios               # compila, instala no simulador e abre o Metro
bunx expo run:ios --device      # iPhone ligado por cabo (pede time de assinatura no Xcode)
bunx expo run:android           # emulador ou aparelho com depuração USB
```

O primeiro build demora, porque o `pod install` baixa o MapLibre pelo Swift Package Manager e o Gradle baixa as dependências do Android.

### Pela nuvem (EAS)

Precisa de conta Expo. O `eas init` cria o projeto no EAS e grava `extra.eas.projectId` no `app.json`. Faça o commit dessa mudança.

```bash
bunx eas-cli login
bunx eas-cli init
bunx eas-cli build --profile development --platform android   # APK
bunx eas-cli build --profile development --platform ios       # .app para o simulador
```

No fim, o EAS mostra um link e um QR code. No Android, abra o link no aparelho e instale o APK. No simulador iOS, `bunx eas-cli build:run -p ios --profile development --latest` baixa e instala o último build desse perfil.

Perfis do `eas.json`:

| Perfil | O que gera |
|---|---|
| `development` | dev client; APK no Android e build de simulador no iOS. Não pede conta Apple paga. |
| `development-device` | dev client para iPhone físico. Pede conta Apple Developer paga e o aparelho registrado com `bunx eas-cli device:create`. |
| `preview` | app sem dev client, com o JavaScript embutido, para testar sem o Metro. No iOS gera build para aparelho, então também pede conta Apple paga e aparelho registrado. |

O `preview` não tem o IP do Metro, então a URL da API cai em `localhost`. Defina `EXPO_PUBLIC_API_URL` nas [variáveis de ambiente do EAS](https://docs.expo.dev/eas/environment-variables/) com uma URL HTTPS. Android e iOS bloqueiam HTTP sem TLS em build release.

## Atualizar o APK preview sem build (EAS Update)

O app tem `expo-updates`. Cada build sai num canal (`channel` no `eas.json`), e o APK `preview` baixa ao abrir o último update publicado no branch `preview` do EAS. O update só vale para o APK com o mesmo `runtimeVersion`. A política `fingerprint` do `app.json` muda esse valor quando algo nativo muda: dependência com código nativo, plugin ou campo nativo do `app.json`.

O workflow `.eas/workflows/preview.yml` roda a cada push na `main` que mexe em `apps/mobile`, `packages/core` ou `bun.lock`:

1. calcula o fingerprint Android com as variáveis do ambiente `preview` do EAS;
2. procura um build `preview` com esse fingerprint. Se um build compatível ainda estiver na fila ou rodando, espera por ele;
3. se achar, publica o JS como update no branch `preview`. Se não achar, gera um APK novo, que entra na fila do plano Free.

O update chega na abertura seguinte do app: a primeira abertura baixa o JS, e a próxima já roda com ele. Para não disparar o workflow num push, ponha `[eas skip]` na mensagem do commit.

O gatilho `push` exige o repositório conectado ao projeto no Expo, em *Project settings* > *GitHub*.

Para publicar um update à mão, sem esperar o merge:

```bash
bunx eas-cli update --branch preview --platform android --environment preview --message "<o que mudou>"
```

O `--environment preview` leva o `EXPO_PUBLIC_API_URL` do EAS para o bundle. Sem ele, o app volta a chamar `localhost`.

O update manual não passa pela fila do workflow e fica ativo até o próximo push na `main`. Para voltar ao código da `main` antes disso, rode o workflow sobre ela: `bunx eas-cli workflow:run .eas/workflows/preview.yml --ref main`. Para voltar a um update anterior, escolha-o em `bunx eas-cli update:republish --branch preview`. Se a `main` já mudou algo nativo, o workflow gera um APK novo e não mexe no update do APK antigo. Nesse caso, republique um update anterior do mesmo runtime para o APK antigo, ou instale o APK novo para rodar o código da `main`.

## Abrir o app no build

1. Na raiz, suba a API: `bun run api`.
2. Em `apps/mobile`, suba o Metro: `bunx expo start`. Com o `expo-dev-client` instalado, o Metro abre no development build por padrão.
3. Abra o Wayboo no aparelho. Ele lista os servidores Metro da rede. Se não aparecer, leia o QR code do terminal com a câmera.

O app chama a API em `http://<IP da máquina do Metro>:8787`. O aparelho precisa estar na mesma rede que a máquina. Com VPN no celular ou rede que isola os aparelhos, o aparelho não alcança nem o Metro nem a API. Nesse caso, exponha os dois:

```bash
cloudflared tunnel --url http://localhost:8787                  # em outro terminal; anote a URL HTTPS
EXPO_PUBLIC_API_URL=<url do túnel> bunx expo start --tunnel     # em apps/mobile; o QR code passa a apontar para o túnel do Metro
```

O túnel rápido do `cloudflared` publica a API local para qualquer pessoa com a URL. Enquanto ele estiver ativo, ela pode registrar um aparelho em `/auth/device` e chamar `/assistant`, o que gera custo se a API tiver chave de um provedor de IA pago. Encerre o `cloudflared` quando o teste terminar.

O app recalcula a URL padrão da API a cada abertura e só grava uma URL escolhida na área de desenvolvedor (7 toques na versão em Ajustes > Sobre) que seja diferente dela. Para voltar ao padrão, apague o campo e toque em Salvar e testar.
