# Wayboo

English · [Português](README.md)

[![CI](https://github.com/caiorg/wayboo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/caiorg/wayboo/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/github/license/caiorg/wayboo)](LICENSE)

Wayboo is a navigation app for Android, iOS and the web. It times every street segment you drive, splits those times by weekday, Saturday or Sunday and by 30-minute slot, and feeds them into the arrival estimate for your next trip.

Turn-by-turn navigation means sending your location to a server. With Wayboo, that server can be a machine you own, started with `docker compose up`. It never stores your name, email or phone number, and one tap in Settings exports or erases everything it holds about you. By default, your raw GPS trace leaves the database in the first cleanup pass after 24 hours have passed since the trip ended. Cleanup runs every hour, and the server operator can change the retention period with `GPS_RETENTION_HOURS`.

<p align="center">
  <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-112/ao-vivo-light-pixel5.png" width="260" alt="Route plan with a copilot summary, live traffic and two routes compared">
  <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-87/nav-393.png" width="260" alt="Navigation screen with the current maneuver, the next one and the arrival time">
  <img src="https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/way-63-64/alertas.png" width="260" alt="Map with clustered community alerts">
</p>

A web build of the app is live at [wayboo.vercel.app](https://wayboo.vercel.app). The interface is in Brazilian Portuguese.

## What works today

### Arrival estimates that learn

- The router (Valhalla) gives a free-flow time for each segment. Wayboo learns the ratio between the time you actually took and that baseline, per segment, day type and 30-minute slot, and older measurements count for less.
- Holidays count as Sundays. The API computes Brazil's national holidays, including the movable ones derived from Easter, and looks up state and city holidays in a per-city calendar built from the [feriados-brasil](https://github.com/joaopbini/feriados-brasil) dataset.
- Every estimate comes with a range, for example "11 min (between 8 and 15 min)". At rush hour, with no history and no live data, the range widens and the app says why.
- New users get the crowd pattern for that day type and time slot, which carries no segment or place.
- Rain, visibility and alerts on the route are learned factors. Weather comes from Open-Meteo.
- Suggested routes are ranked by weights learned from the routes you pick. The weights cover time, distance, tolls, highways, turns, familiar roads, alerts and estimate uncertainty.

### Navigation

- Voice guidance that keeps going with the screen locked on Android and iOS. The app only asks for "while using the app" location permission.
- Lane guidance for the next maneuver, the road's speed limit and a speeding warning.
- Stops along the way. Rerouting keeps the stops you haven't reached yet and never sends you back to one you skipped.
- Offline maps. The app downloads the map along the route corridor in chunks of about 46 MB each. If the app gets closed mid-trip with no signal, the saved trip resumes the next time you open it.
- A simulation mode that drives the route without feeding anything into the learning model.

### Live traffic, opt-in only

While you drive, the app uploads GPS every 15 seconds, and the server keeps that trace for the retention window. With crowd learning on, the API also keeps one measurement per finished segment per person. A measurement counts toward estimates during the live window, which is 15 minutes by default and can be shortened to 5 in the developer area. After that, it leaves the database on the next read or write, or in the hourly cleanup. A segment affects anyone's estimate only after at least 3 distinct people drove it within the window, not counting the person asking for the route. Each measurement loses half its weight every 5 minutes. The threshold is configurable from 2 to 100, and the code rejects anything below 2. Slow segments show up on the map, and the route plan shows how many minutes current traffic adds.

### Community alerts

There are eight alert types: crash, traffic, hazard, pothole, police, speed camera, road closed and flooding. Each type has its own lifetime, from 30 minutes for traffic to 180 days for speed cameras. An upvote renews the lifetime, and once downvotes outnumber upvotes by three, the alert disappears from the map.

### AI copilot, optional

- Free-text requests such as "ir pro trabalho passando num posto, sem pedágio, e chegar às 8:30" (go to work via a gas station, no tolls, arrive by 8:30) become a destination, stops, restrictions and a target time.
- Before you start, a summary explains which route to take and why. The stats screen can write a summary of your commutes.
- The server can use Anthropic, OpenAI, OpenRouter or a local Ollama model that needs no key and no outside service.
- Anyone can bring their own Anthropic, OpenAI or OpenRouter key. On Android and iOS it stays in the Keychain or Keystore. On the web it sits in the browser's local storage, and the developer area warns about that. The key goes out only with AI requests, and the API never writes it to the database or the logs.
- With no AI configured, the copilot parses the request and picks the route with fixed rules.

### Your data

- Each device identifies itself with a random 256-bit token. The server keeps only its SHA-256 hash.
- Under Settings > Privacy, "Exportar meus dados" produces a JSON file with everything the server has tied to you, and "Apagar meus dados do servidor" deletes it, as Article 18 of Brazil's LGPD requires.
- Settings lists your connected devices and lets you revoke any of them.

### Developer area

Tapping the version seven times under Settings > About opens the developer area. On first boot the API logs a one-time activation code. With that code and a TOTP authenticator, whoever runs the server can change limits, such as the live traffic threshold, without restarting the API. Every change goes into a log with the old and new values.

## Free and open

Wayboo is free software under the [AGPL-3.0](LICENSE). If you run a modified version as a network service, you have to offer its source code to the people who use it.

The project commits to the following:

- The self-hosted version is free and will stay free.
- Self-hosting runs the same code as any future cloud the project operates. The only parts left out of this repository are the ones needed solely to run that cloud.
- If the project ever charges for anything, it will charge for the infrastructure it hosts, never for the software.

There is no pricing, plan or date.

## Getting started

### Development

You need [Bun](https://bun.sh) 1.3.6 and Node.js 24, the same version the API's Docker image uses.

```sh
bun install
cp .env.example .env   # optional: without an AI key, the copilot uses fixed rules
bun run api            # API at http://localhost:8787
bun run web            # web app at http://localhost:8081, in a second terminal
```

Out of the box, the API uses the public Valhalla and Photon servers and writes to a SQLite file at `apps/api/wayboo.db`. The comments in `.env.example` explain every variable and which sections to fill in for each setup. They are in Portuguese.

On Android and iOS the app uses native modules that Expo Go doesn't ship, MapLibre among them, so you need a development build, either local or through EAS. The steps are in [`apps/mobile/README.md`](apps/mobile/README.md).

Other commands:

```sh
bun run typecheck                    # TypeScript across all three packages
bun run test                         # Vitest across all three packages
bun run seed --user <id>             # 20 days of synthetic home-to-work commutes for one user
bun run simulate-live --api <url> --from <lat,lon> --to <lat,lon>
                                     # synthetic drivers to exercise live traffic
```

All `simulate-live` options, and how to clean up the users it creates, are in [`docs/self-host.md`](docs/self-host.md#trânsito-ao-vivo-simulado).

### Self-hosting

`docker-compose.yml` brings up the API, routing (Valhalla), search (Photon), map tiles (a PMTiles file built by Planetiler) and a Caddy gateway on a single port. After the initial setup, the only request that leaves the machine is the optional weather lookup. AI requests leave too if you configure a remote provider instead of Ollama.

```sh
cp .env.example .env   # set PUBLIC_URL, OSM_EXTRACT_URL and PHOTON_REGION
docker compose up -d --build
curl http://localhost:8080/health
```

The default region is Andorra, which is small enough for a test run. Disk and memory needs per region, HTTPS, running Ollama on the same machine and refreshing the data are covered in [`docs/self-host.md`](docs/self-host.md), which is in Portuguese.

## Privacy

[`docs/privacidade.md`](docs/privacidade.md), in Portuguese, lists every database table, what it holds, why, and for how long, plus what goes to outside services. A few highlights:

- The raw GPS trace leaves the database in the first cleanup pass once `GPS_RETENTION_HOURS` hours have passed since the trip ended. Cleanup runs when the API starts and every hour. The default is 24, and `0` deletes it in the next pass.
- The crowd model receives only each segment's relative duration, tagged with day type and 30-minute slot. It never receives a trace, a place or a `user_id`.
- Outside self-hosting, the router gets the exact origin and destination, and search gets the query text plus your position rounded to about 1 km. None of these requests identify the user.

## Architecture

The repository is a Bun workspaces monorepo, written entirely in TypeScript.

| Folder | Contents | Stack |
| --- | --- | --- |
| `apps/mobile` | Android, iOS and web app | Expo SDK 58, Expo Router, React Native 0.88, MapLibre, Zustand |
| `apps/api` | API, per-user and crowd learning, copilot | Fastify 5, SQLite (`node:sqlite`), Zod, Anthropic and OpenAI SDKs |
| `packages/core` | ETA model, navigation, lanes, speed and shared types | Plain TypeScript, Zod is the only dependency |
| `selfhost` | Gateway config | Caddy |

Map data and search come from OpenStreetMap, with styles from OpenFreeMap, routes from Valhalla and addresses from Photon. CI runs the typecheck, the tests and the web build on every pull request.

## Contributing

- Open an [issue](https://github.com/caiorg/wayboo/issues) for a bug or a proposal.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/) with the package as scope, for example `fix(mobile): ...` or `feat(api): ...`. The project writes commit messages and PR titles in Portuguese.
- A pull request has to pass CI: `bun run typecheck`, `bun run test`, `bun test ./.github/scripts` and the web build (`bunx expo export --platform web` in `apps/mobile`).
- CodeRabbit reviews every pull request, in Portuguese. In `apps/api` it checks whether location data is collected, logged or kept beyond what's needed. In `packages/core/src/learning` it checks the statistics of the ETA model.
- UI text and documentation are in Portuguese.
- Screenshots and other PR images go to the orphan branch `assets/pr-screenshots`, never to `main`. In the pull request, link each image by its raw URL on that branch, for example `https://raw.githubusercontent.com/caiorg/wayboo/assets/pr-screenshots/<folder>/<file>.png`.
- For pull requests opened from a branch in this repository, each item in the `## Pendências` section of the description becomes an issue on merge. The format is defined in [`.github/scripts/pendencias.ts`](.github/scripts/pendencias.ts).

## License

[GNU Affero General Public License v3.0](LICENSE).
