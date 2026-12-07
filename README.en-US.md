<h1 align="center">Wayboo</h1>

<p align="center">
  A navigation app for Android, iOS and the web that learns how long each street segment takes you and runs on a server you own.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.md">Português</a>
</p>

<p align="center">
  <a href="https://github.com/caiorg/wayboo/actions/workflows/ci.yml"><img src="https://github.com/caiorg/wayboo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/caiorg/wayboo" alt="License: AGPL-3.0"></a>
  <a href="https://wayboo.vercel.app"><img src="https://img.shields.io/badge/demo-wayboo.vercel.app-2563eb" alt="Web demo at wayboo.vercel.app"></a>
</p>

## TL;DR

- **Estimates that learn.** Wayboo times every street segment you drive, split by weekday, Saturday or Sunday and by 30-minute slot, and uses those times in your next arrival estimate.
- **Your own server.** `docker compose up` starts the API, routing, search and map tiles on a machine you control. After the initial setup, only three things leave it: the optional weather lookup, AI calls if you pick a remote provider, and certificate renewal if you use HTTPS with a domain.
- **Minimal data.** No name, email or phone number. By default, the raw GPS trace leaves the database in the first hourly cleanup after 24 hours have passed since the trip ended. One tap in Settings exports or erases your data.
- **Opt-in live traffic.** With the default settings, a segment shows up only after at least 3 accounts, not counting the one asking for the route, drove it in the last 15 minutes.
- **Optional AI.** The copilot runs on Anthropic, OpenAI, OpenRouter or a local Ollama model. Without AI, it follows fixed rules.
- **Free.** The code is AGPL-3.0, and self-hosting is free and will stay free.

> [!NOTE]
> The app's interface, the docs and the comments in `.env.example` are in Brazilian Portuguese.

<table align="center">
  <tr>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-112/ao-vivo-dark-pixel5.png">
        <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-112/ao-vivo-light-pixel5.png" width="240" alt="Route plan with a copilot summary, live traffic and two routes compared">
      </picture>
      <br><sub>Route plan with copilot and live traffic</sub>
    </td>
    <td align="center" width="33%">
      <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-87/nav-393.png" width="240" alt="Navigation screen with the current maneuver, the next one and the arrival time">
      <br><sub>Turn-by-turn with arrival time</sub>
    </td>
    <td align="center" width="33%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-63-64/alertas-escuro.png">
        <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-63-64/alertas.png" width="240" alt="Map with clustered community alerts">
      </picture>
      <br><sub>Community alerts on the map</sub>
    </td>
  </tr>
</table>

## What works today

### Arrival estimates that learn

Each estimate starts from the free-flow time the router (Valhalla) gives for each segment and applies the ratio Wayboo measured there. It comes with a range, for example "11 min (between 8 and 15 min)".

```mermaid
flowchart LR
  R["Valhalla<br/>free-flow time"] --> M["ETA model"]
  H["Your history per segment,<br/>day type and 30-min slot"] --> M
  C["Crowd pattern per<br/>day type and slot"] --> M
  L["Live traffic<br/>opt-in only"] --> M
  F["Rain, visibility<br/>and alerts on the route"] --> M
  M --> E["11 min<br/>between 8 and 15 min"]
```

<details>
<summary>How the model works</summary>

- Wayboo learns the ratio between the time you actually took and the router's time, per segment, day type and 30-minute slot, and older measurements count for less.
- Holidays count as Sundays. The API computes Brazil's national holidays, including the movable ones derived from Easter, and looks up state and city holidays in a per-city calendar built from the [feriados-brasil](https://github.com/joaopbini/feriados-brasil) dataset.
- At rush hour, with no history and no live data, the range widens and the app says why.
- New users get the crowd pattern for that day type and time slot, which carries no segment or place.
- Rain, visibility and alerts on the route are learned factors. Weather comes from Open-Meteo.
- Suggested routes are ranked by weights learned from the routes you pick. The weights cover time, distance, tolls, highways, turns, familiar roads, alerts and estimate uncertainty.

</details>

### Navigation

- Voice guidance that keeps going with the screen locked on Android and iOS. The app only asks for "while using the app" location permission.
- Lane guidance for the next maneuver, the road's speed limit and a speeding warning.
- Stops along the way. Rerouting keeps the stops you haven't reached yet and never sends you back to one you skipped.
- Offline maps. The app downloads the map along the route corridor in chunks of about 46 MB each. If the app gets closed mid-trip with no signal, the saved trip resumes the next time you open it.
- A simulation mode that drives the route without feeding anything into the learning model.

### Live traffic, opt-in only

A segment affects anyone's estimate only after at least 3 distinct accounts, by default, drove it within the live window, not counting the account asking for the route. Slow segments show up on the map, and the route plan shows how many minutes current traffic adds.

```mermaid
flowchart LR
  G["App uploads GPS<br/>every 15 s"] --> S[("Raw trace<br/>24 h retention by default")]
  G -->|"crowd learning on"| O[("One measurement per<br/>segment per person")]
  O --> Q{"Account threshold met in the window?<br/>3 by default"}
  Q -->|yes| E["Feeds the ETA<br/>and colors the map"]
  Q -->|no| N["Affects no one's<br/>estimate"]
```

<details>
<summary>Timing and limits</summary>

- The server keeps the raw trace for the retention period whether or not you opted in.
- The live window is 15 minutes by default and can be shortened to 5 in the developer area. After that, a measurement leaves the database on the next read or write, or in the hourly cleanup.
- Each measurement loses half its weight every 5 minutes.
- The account threshold is configurable from 2 to 100, and the code rejects anything below 2.
- The threshold counts accounts, not people. Someone who creates several opted-in accounts can meet it alone and infer another person's measurement. [`docs/privacidade.md`](docs/privacidade.md) describes this risk.
- Turning off the opt-in deletes your live measurements right away.

</details>

### Community alerts

| Type | Lifetime |
| --- | --- |
| Traffic | 30 min |
| Crash | 45 min |
| Hazard | 1 h |
| Police | 1 h |
| Flooding | 3 h |
| Road closed | 6 h |
| Pothole | 14 days |
| Speed camera | 180 days |

An upvote renews the lifetime. Each downvote cuts a third of the type's lifetime, and once downvotes outnumber upvotes by three, the alert disappears from the map.

### AI copilot, optional

Free-text requests such as "ir pro trabalho passando num posto, sem pedágio, e chegar às 8:30" (go to work via a gas station, no tolls, arrive by 8:30) become a destination, stops, restrictions and a target time. Before you start, a summary explains which route to take and why. The stats screen can write a summary of your commutes.

| Provider | Key | Does the request leave the machine? |
| --- | --- | --- |
| Anthropic, OpenAI, OpenRouter | The server's, or each person's own | Yes |
| Ollama | None | No, if Ollama runs on the same machine |
| None | None | No. The copilot parses the request and picks the route with fixed rules |

<details>
<summary>Where each person's key is stored</summary>

On Android and iOS the key stays in the Keychain or Keystore. On the web it sits in the browser's local storage, and the developer area warns about that. The key goes out only with AI requests, and the API never writes it to the database or the logs.

</details>

### Your data

- Each device identifies itself with a random 256-bit token. The server keeps only its SHA-256 hash.
- Under Settings > Privacy, "Exportar meus dados" produces a JSON file with everything the server has tied to you, and "Apagar meus dados do servidor" deletes it, as Article 18 of Brazil's LGPD requires. After deletion, only two things remain: alerts you created, with no author, until they expire, and your `user_id` on a list of deleted ids, so an app backup can't bring it back. [`docs/privacidade.md`](docs/privacidade.md) has the details.
- Settings lists your connected devices and lets you revoke any of them except the last active one. To sign out of that one, delete your data.

### Developer area

Tapping the version seven times under Settings > About opens the developer area. On first boot the API logs a one-time activation code. With that code and a TOTP authenticator, whoever runs the server can change limits, such as the live traffic threshold, without restarting the API. Every change goes into a log with the old and new values.

## Free and open

Wayboo is free software under the [AGPL-3.0](LICENSE). If you run a modified version as a network service, you have to offer its source code to the people who use it.

> [!IMPORTANT]
> The project commits to the following:
>
> - The self-hosted version is free and will stay free.
> - Self-hosting runs the same code as any future cloud the project operates. The only parts left out of this repository are the ones needed solely to run that cloud.
> - If the project ever charges for anything, it will charge for the infrastructure it hosts, never for the software.
>
> There is no pricing, plan or date.

The governance behind these commitments is in [`GOVERNANCE.md`](GOVERNANCE.md), in Portuguese.

## Getting started

### Development

You need [Bun](https://bun.sh) 1.3.6 and Node.js 24, the same version the API's Docker image uses.

```sh
bun install
cp .env.example .env   # optional: without an AI key, the copilot uses fixed rules
bun run api            # API at http://localhost:8787
bun run web            # web app at http://localhost:8081, in a second terminal
```

Out of the box, the API uses the public Valhalla and Photon servers and writes to a SQLite file at `apps/api/wayboo.db`. The comments in `.env.example` explain every variable and which sections to fill in for each setup.

> [!NOTE]
> On Android and iOS the app uses native modules that Expo Go doesn't ship, MapLibre among them, so you need a development build, either local or through EAS. The steps are in [`apps/mobile/README.md`](apps/mobile/README.md).

| Command | What it does |
| --- | --- |
| `bun run typecheck` | Runs TypeScript across all three packages |
| `bun run test` | Runs Vitest across all three packages |
| `bun run seed --user <id>` | Creates 20 days of synthetic home-to-work commutes for one user |
| `bun run simulate-live --api <url> --from <lat,lon> --to <lat,lon>` | Simulates drivers to exercise live traffic |

All `simulate-live` options, and how to clean up the users it creates, are in [`docs/self-host.md`](docs/self-host.md#trânsito-ao-vivo-simulado).

### Self-hosting

`docker-compose.yml` puts everything behind a Caddy gateway on a single port.

```mermaid
flowchart LR
  App["App"] -->|"port 8080"| GW["Caddy"]
  GW -->|"/"| API["API"]
  GW -->|"/tiles"| T["PMTiles<br/>built by Planetiler"]
  GW -->|"/map"| A["Styles, fonts<br/>and sprites"]
  API --> V["Valhalla<br/>routing"]
  API --> P["Photon<br/>search"]
  API --> DB[("SQLite")]
  API -.->|"optional"| W["Open-Meteo<br/>weather"]
```

On the first run, the stack downloads the OpenStreetMap extract and builds the map tiles and the routing graph. After that, the only request that leaves the machine is the weather lookup. AI requests leave too if you configure a remote provider instead of Ollama. With HTTPS on a domain, Caddy also makes a periodic outside call to renew the certificate.

```sh
cp .env.example .env   # set PUBLIC_URL, OSM_EXTRACT_URL and PHOTON_REGION
docker compose up -d --build
curl http://localhost:8080/health
```

> [!TIP]
> The default region is Andorra, which is small enough for a test run. Disk and memory needs per region, HTTPS, running Ollama on the same machine and refreshing the data are covered in [`docs/self-host.md`](docs/self-host.md).

## Privacy

[`docs/privacidade.md`](docs/privacidade.md) lists every database table, what it holds, why, and for how long. The main deadlines:

| Data | When it leaves the database |
| --- | --- |
| Raw GPS trace | In the first cleanup after `GPS_RETENTION_HOURS` hours have passed since the trip ended. The default is 24, and `0` deletes it in the next pass. A trip that never ends counts as abandoned 24 hours after its last upload, or after the retention period if that is longer |
| Live traffic measurement, opt-in only | After the live window ends, 15 minutes by default, on the next read or write or in the hourly cleanup. Turning off the opt-in deletes it right away |
| Alerts you created | They leave the map when they expire. The row and its votes go `GPS_RETENTION_HOURS` hours later |
| Trip history, learned times and places | When you delete them under Settings > Privacy |

Cleanup runs when the API starts and every hour. The crowd model receives only each segment's relative duration, tagged with day type and 30-minute slot. It never receives a trace, a place or a `user_id`.

<details>
<summary>What goes to outside services when you don't self-host</summary>

| Service | What it receives |
| --- | --- |
| Router (Valhalla) | Exact origin, stops and destination |
| Weather (Open-Meteo) | Origin rounded to about 110 m |
| Text search (Photon) | The query text and your position rounded to about 1 km |
| Reverse search (Photon) | The coordinate the app sends, unrounded |

None of these requests identify the user. The full list is in [`docs/privacidade.md`](docs/privacidade.md).

</details>

## Architecture

The repository is a Bun workspaces monorepo, written entirely in TypeScript.

| Folder | Contents | Stack |
| --- | --- | --- |
| `apps/mobile` | Android, iOS and web app | Expo SDK 58, Expo Router, React Native 0.88, MapLibre, Zustand |
| `apps/api` | API, per-user and crowd learning, copilot | Fastify 5, SQLite (`node:sqlite`), Zod, Anthropic and OpenAI SDKs |
| `packages/core` | ETA model, navigation, lanes, speed and shared types | Plain TypeScript, Zod is the only dependency |
| `selfhost` | Gateway config | Caddy |

Map data and search come from OpenStreetMap, with styles from OpenFreeMap, routes from Valhalla and addresses from Photon.

## Contributing

Open an [issue](https://github.com/caiorg/wayboo/issues) for a bug or a proposal. [`CONTRIBUTING.md`](CONTRIBUTING.md) walks through a pull request and the DCO. [`GOVERNANCE.md`](GOVERNANCE.md) covers the license of contributions and who makes decisions. Both are in Portuguese.

Before you open a pull request, run what CI runs:

```sh
bun run typecheck
bun run test
bun test ./.github/scripts
cd apps/mobile && bunx expo export --platform web
```

- Commits follow [Conventional Commits](https://www.conventionalcommits.org/) with the package as scope, for example `fix(mobile): ...` or `feat(api): ...`. The project writes commit messages and PR titles in Portuguese.
- Sign off every commit with `git commit -s`. The project uses the DCO, not a CLA, and the `DCO` check fails the pull request if any commit lacks a `Signed-off-by` line with the author's email.
- CodeRabbit reviews every pull request, in Portuguese. In `apps/api` it checks whether location data is collected, logged or kept beyond what's needed. In `packages/core/src/learning` it checks the statistics of the ETA model.
- UI text and documentation are in Portuguese.
- For pull requests opened from a branch in this repository, each item in the `## Pendências` section of the description becomes an issue on merge. The format is defined in [`.github/scripts/pendencias.ts`](.github/scripts/pendencias.ts).

> [!WARNING]
> Screenshots and other PR images go to the orphan branch `assets/pr-screenshots`, never to `main`. In the pull request, link each image by its raw URL on that branch, for example `https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/<folder>/<file>.png`.

## License

[GNU Affero General Public License v3.0](LICENSE).
