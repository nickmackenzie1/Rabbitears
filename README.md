# Rabbit Ears

A fake cable box for the House. Channels play old off-air recordings from the
Internet Archive, original commercials and all, and every channel is always
"on": tune in and you land mid-show, just like real TV. Every screen in the
house sees the same moment on the same channel.

## How it works

- Each channel is an Archive search (`channels.json`).
- On start, the server collects the matching items, picks one playable video
  per programme, and caches the list in `/data/cache` (refreshed weekly).
- The channel's running order is a seeded shuffle that loops forever from
  1 Jan 2000, so "what's on now" is pure arithmetic: no database, no drift.
- Optional `breaks` add short clips (old commercials) between tapes.
- Video streams straight from archive.org; nothing is downloaded.

## Tidy-up with Ollama

If Ollama is reachable, each channel's tapes go past the local model once
when they're gathered. It:

- drops uploads that don't belong (DVD rips with the ads cut, reaction
  videos, game footage, things that only mention the channel in passing)
- rewrites messy Archive titles into guide titles, e.g.
  "sat morn cartoons 10-94 VHS rip WGN pt2" → "WGN Saturday Cartoons · Oct '94"
- writes the one-line blurb shown in the info bar and guide

Verdicts are cached per item, so the weekly refresh only asks about new
uploads. It never empties a channel: if the model drops nearly everything,
its drops are ignored. If Ollama is off, raw titles are used.

| Env | Default |
| --- | --- |
| `OLLAMA_URL` | `http://host.containers.internal:11434` (Ollama on the box itself) |
| `OLLAMA_MODEL` | `qwen3:8b` |
| `AI` | `on` (`off` to skip entirely) |

Add `"ai": false` to a channel to skip it for that channel (the ads-only
channel is a good candidate if it's slow).

## Remote

| Key | Does |
| --- | --- |
| ▲ / ▼, PgUp / PgDn | Channel up / down |
| 0–9 | Type a channel number |
| G or Enter | TV guide (▲ ▼ to browse, Enter to tune, Esc to close) |
| I or Space | What's on |
| F | Full screen |
| M | Mute |

Mouse or tap shows the info bar with CH − / CH + / Guide buttons.
Open `/?autostart` to skip the "Turn on" screen (it starts muted until
you press something, because browsers block sound before a click).

## Run it on the box

The image builds on every push to `main` and lands at
`ghcr.io/nickmackenzie1/rabbitears:latest`.

Compose file for `~/stacks/rabbitears/compose.yaml` (one-line JSON is valid
YAML, so it pastes safely):

```json
{"services":{"rabbitears":{"image":"ghcr.io/nickmackenzie1/rabbitears:latest","container_name":"rabbitears","restart":"unless-stopped","ports":["8790:8790"],"volumes":["./data:/data:Z"],"environment":{"TZ":"America/Toronto"}}}}
```

```sh
mkdir -p ~/stacks/rabbitears/data
sudo firewall-cmd --permanent --add-port=8790/tcp && sudo firewall-cmd --reload
```

Caddy: `tv.mackenzie.house { reverse_proxy 127.0.0.1:8790 }`

## Channels

Edit `/data/channels.json` (written from `channels.example.json` on first
start), then `curl -X POST http://localhost:8790/api/reload`.

```json
{
  "id": "saturday-90s",          // unique, used in URLs and cache
  "num": 3,                      // channel number on the remote
  "call": "TOON",                // short call letters under the number
  "name": "Saturday Morning '90s",
  "blurb": "One line for the guide.",
  "query": "\"saturday morning\" AND commercials AND year:[1992 TO 2000]",
  "collection": "vhsvault",      // optional: limit to one Archive collection
  "rows": 60,                    // how many Archive items to pull
  "minMinutes": 10,              // skip clips shorter than this
  "breaks": {                    // optional filler between tapes
    "query": "subject:(commercials) AND year:[1992 TO 2000]",
    "seconds": 90,               // at least this much filler per break
    "maxSeconds": 120            // ignore filler clips longer than this
  }
}
```

Search syntax is the Archive's advanced search; try a query on
archive.org/advancedsearch.php first. `POST /api/channels/<id>/refresh`
re-gathers one channel.

## API

- `GET /api/channels`
- `GET /api/channels/:id/now` – current entry, offset, next three shows
- `GET /api/guide?from=<ms>&to=<ms>`
- `POST /api/channels/:id/refresh`, `POST /api/reload`

## Develop

```sh
npm start     # http://localhost:8790
npm test
```

No dependencies; Node 20+.

## Next up

- Channel builder screen (search the Archive, tick tapes, save)
- Hub integration (sign-in, House design rules)
- Optional caching of favourite tapes on the NAS

The recordings on the Archive are other people's uploads, many of them
copyrighted broadcasts. Keep this a private stream for the house.
