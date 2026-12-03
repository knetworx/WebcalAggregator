# WebcalAggregator

Disclaimer: This plugin was created primarily with Claude Code (including the rest of the README below this disclaimer.) I really only wanted it for my own usage, and couldn't find an existing extension that I liked. The only reason I've made the repo public is so I could provide a privacy policy URL to Chrome so I could properly host the plugin on the Chrome Web Store and install it to my other computers.

Combine many calendar subscriptions (hockey teams, physio, massage, chiro, …) into **one webcal link** you can hand to your work calendar, your partner, or anyone else. Add or remove subscriptions later and every subscriber picks up the change automatically; the link never changes.

Two parts:

| Part | What it does |
| --- | --- |
| `server/` | Tiny zero-dependency service. Stores your aggregates, fetches the upstream feeds, merges them, and serves the combined `.ics` at a secret URL. The request handler is a plain `(Request) => Response` function, so the same code runs on Node (`server/index.js`) and on Cloudflare Workers (`worker/index.js`). |
| `extension/` | Chrome extension (Manifest V3). Adds an **Aggregate calendar** entry under *Add calendar* in Google Calendar settings, plus an **Aggregate calendars** section for editing existing ones. Also works from the toolbar popup. |

<p align="center">
  <img src="docs/images/create-dialog.png" width="49%" alt="Create aggregate calendar dialog inside Google Calendar settings" />
  <img src="docs/images/edit-dialog.png" width="49%" alt="Editing an aggregate: link, subscriptions with fetch status, add/remove" />
</p>

## How it works

```
 TeamSnap feed ─┐
 Physio feed   ─┼─▶  server merges & caches  ─▶  webcal://your-host/cal/<secret-token>/hockey.ics
 Chiro feed    ─┘                                        ▲              ▲              ▲
                                                    your work cal   wife's cal   your personal cal
```

* Each aggregate gets a 48-hex-char token. Knowing the token is the only credential needed to *read* the feed (Google Calendar can't send auth headers), so treat the link like Google's own "secret address in iCal format".
* Managing aggregates (create / edit / delete) requires the API key you configure on the server. The extension stores it once in Chrome sync storage.
* Upstream feeds are fetched lazily when the aggregate is requested and cached (15 min by default). If a provider is down, its last good copy is served so one flaky feed never blanks the whole calendar.
* Events keep their original `UID`s, so Google treats them as the same events over time. If two feeds ever collide on a `UID`, the second gets namespaced instead of dropped.
* Optional per-subscription label prefix (`Wolves: Game vs Rockets`) so you can tell teams apart inside one calendar.

Google Calendar refreshes URL subscriptions on its own schedule (usually every 12–24 hours; you can't force it). That applies to any webcal feed, aggregate or not.

## 1. Run the server

The server must be reachable from the public internet over HTTPS, because Google's servers fetch the feed, not your browser. Any small VPS, Fly.io, Railway, Render, a Raspberry Pi behind Cloudflare Tunnel, etc. works — or Cloudflare Workers, which needs no host at all.

### Cloudflare Workers (recommended — free, nothing to host)

The same code runs on Workers: [server/app.js](server/app.js) is a plain `(Request) => Response` handler, and aggregates live in Workers KV instead of a JSON file. The free tier (100k requests/day) is far more than a calendar feed needs, and `*.workers.dev` gives you public HTTPS without owning a domain.

```bash
npm install
npx wrangler login                              # opens a browser; free signup, no credit card

npx wrangler kv namespace create AGGREGATES     # prints an id — paste it into wrangler.toml
npx wrangler secret put WEBCAL_API_KEY          # paste a key from: openssl rand -hex 32

npm run worker:deploy
```

Deploy prints your URL, e.g. `https://webcal-aggregator.<your-subdomain>.workers.dev`. That host is what the extension talks to and what Google fetches; leave `PUBLIC_BASE_URL` empty and feed links are derived from it automatically.

To run it locally first — simulated KV, no account needed:

```bash
cp .dev.vars.example .dev.vars   # then put your API key in it
npm run worker:dev               # http://127.0.0.1:8787
```

`npm run worker:tail` streams live logs from the deployed Worker.

**KV is eventually consistent**: a newly created aggregate can take up to ~60s to be visible in every region. This is invisible in normal use because every mutating endpoint returns the full updated object, so the extension never re-reads to see its own write.

### Docker

```bash
git clone https://github.com/knetworx/WebcalAggregator
cd WebcalAggregator
cp .env.example .env
# edit .env: set WEBCAL_API_KEY (openssl rand -hex 32) and PUBLIC_BASE_URL (https://cal.example.com)
docker compose up -d --build
```

Put a TLS-terminating reverse proxy (Caddy, nginx, Cloudflare Tunnel) in front of port 8080. With Caddy that's the whole config:

```
cal.example.com {
    reverse_proxy localhost:8080
}
```

Data lives in the `webcal-data` volume as a single JSON file. Back it up if you care about it.

### Plain Node (≥ 20)

```bash
WEBCAL_API_KEY=... PUBLIC_BASE_URL=https://cal.example.com node server/index.js
```

`server/index.js` reads `process.env` directly and does not parse `.env` itself. To use an env file, let Node load it:

```bash
node --env-file=.env server/index.js   # same as: npm run dev
```

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `WEBCAL_API_KEY` | (required) | Bearer token for the management API. |
| `PUBLIC_BASE_URL` | derived from request | Base URL used when building feed links. Set it when behind a proxy. |
| `PORT` | `8080` | Listen port. Node only. |
| `DATA_FILE` | `./data/aggregates.json` | Where aggregates are stored. Node only; on Workers this is the `AGGREGATES` KV namespace. |
| `CACHE_TTL_SECONDS` | `900` | How long an upstream fetch is reused. |
| `FETCH_TIMEOUT_MS` | `15000` | Upstream fetch timeout. |
| `MAX_FEED_BYTES` | `5242880` | Refuse upstream feeds larger than this. |
| `ALLOW_PRIVATE_URLS` | `false` | Allow subscribing to localhost / LAN feeds. |

The same names are used on every runtime; only where you set them differs. Node reads `process.env` (via `--env-file=.env`), Docker Compose reads `.env`, and Workers reads `[vars]` in `wrangler.toml` — except `WEBCAL_API_KEY`, which belongs in `wrangler secret put` (or `.dev.vars` locally) so it never lands in git.

## 2. Install the extension

1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and pick the `extension/` folder.
2. The settings page opens automatically (or click the extension icon → *Extension settings*). Enter your server URL and API key, then **Save & test connection**. Chrome will ask permission to talk to that host.
3. Open Google Calendar → ⚙ **Settings**. Under **Add calendar** you'll now see **Aggregate calendar**.

### Using it

* **Create**: Settings → Add calendar → **Aggregate calendar**. Name it, paste as many `webcal://` / `https://` subscription URLs as you like (**Add another subscription** for more), and click **Create calendar**. Labels are auto-filled from each feed's calendar name.
* **Subscribe yourself**: click **Add to this Google Calendar**. You land on Google's *From URL* page with the link already filled in; click *Add calendar*.
* **Share**: copy the `webcal://` link and send it to your wife / add it on your work account via *From URL*.
* **Edit**: the **Aggregate calendars** section in the settings nav lists every aggregate. Open one to add/remove subscriptions, see per-subscription fetch status and event counts, rename, or delete. Saving changes what the existing link serves; subscribers don't need to do anything.
* **New link**: invalidates the current token and issues a new one (e.g. if the old link leaked). Everyone must re-subscribe after this.

The nav injection matches the English Google Calendar UI ("From URL", "Settings for other calendars"). Other languages fall back to a floating **Aggregate calendars** button on the settings page, and the toolbar popup always works. To add a translation, edit `LABELS` at the top of `extension/content.js`.

## API

All management endpoints need `Authorization: Bearer <WEBCAL_API_KEY>`. Feed endpoints need nothing.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness (public). |
| `GET` | `/api/aggregates` | List aggregates (with `feedUrl` / `webcalUrl`). |
| `POST` | `/api/aggregates` | Create. Body: `{ "name", "description?", "sources": [{ "url", "name?", "prefix?" }] }` |
| `GET` | `/api/aggregates/:id` | Fetch one. |
| `PATCH` | `/api/aggregates/:id` | Update `name`, `description`, and/or replace `sources` (keep `id` on sources you want to preserve). |
| `DELETE` | `/api/aggregates/:id` | Delete. |
| `POST` | `/api/aggregates/:id/sources` | Add one source. |
| `PATCH` | `/api/aggregates/:id/sources/:sid` | Edit one source. |
| `DELETE` | `/api/aggregates/:id/sources/:sid` | Remove one source. |
| `GET` | `/api/aggregates/:id/status[?refresh=1]` | Per-source fetch status, event counts, errors. |
| `POST` | `/api/aggregates/:id/refresh` | Drop the cache and re-fetch. |
| `POST` | `/api/aggregates/:id/rotate-token` | Issue a new feed link. |
| `POST` | `/api/validate-url` | Fetch a URL once and report whether it's a usable feed. |
| `GET` | `/cal/:token/<name>.ics` | The merged calendar (also `/cal/:token.ics`, `/cal/:token`). |

Example without the extension:

```bash
curl -X POST https://cal.example.com/api/aggregates \
  -H "Authorization: Bearer $WEBCAL_API_KEY" -H 'Content-Type: application/json' \
  -d '{"name":"Hockey","sources":[{"url":"webcal://teamsnap.example/wolves.ics","name":"Wolves"}]}'
```

## Development

```bash
npm test                 # server unit + integration tests (node:test, no deps)
npm run icons            # regenerate extension/icons/*.png
npm i -D playwright && npm run test:e2e
                         # drives the extension in Chromium against a mock Google Calendar
                         # settings page; screenshots land in extension/test/screenshots/
```

Layout:

```
server/   index.js (boot) · app.js (routes) · ical.js (parse/merge) · fetcher.js (cache) · store.js (JSON persistence)
extension/ manifest.json · background.js (API proxy) · content.js (Google Calendar injection)
           ui.js + ui.css (shared manager UI) · popup.* · options.*
```

## Limitations / notes

* Read-only by design: it republishes upstream events; it doesn't edit them.
* Google's refresh cadence for URL calendars is out of our control. Apple Calendar and Outlook honour their own refresh settings.
* The server keeps one JSON file and an in-memory cache; it's built for one household, not a SaaS. Don't expose the API key.
* Google Calendar's DOM is unversioned. If Google redesigns the settings page, the injected nav entries may stop appearing until `content.js` is updated, but the popup keeps working.
