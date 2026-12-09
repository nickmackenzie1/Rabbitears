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

Uploads that hold several programmes (a tape with three movies, say) are
reviewed one programme at a time, so each gets its own title and summary.
Verdicts are cached per programme, so the weekly refresh only asks about new
uploads. It never empties a channel: if the model drops nearly everything,
its drops are ignored. If Ollama is off, raw titles are used.

| Env | Default |
| --- | --- |
| `OLLAMA_URL` | `http://host.containers.internal:11434` (Ollama on the box itself) |
| `OLLAMA_MODEL` | `qwen3:8b` |
| `AI` | `on` (`off` to skip entirely) |

Add `"ai": false` to a channel to skip it for that channel (the ads-only
channel is a good candidate if it's slow).

## Pages

| Page | What it's for |
| --- | --- |
| `/home` | Start here: buttons for everything, what the box is doing, what each TV is showing |
| `/` | The TV itself |
| `/remote` | Phone remote, On Demand browsing, make a channel, channel ideas |
| `/status` | Behind the Scenes: live jobs and progress, every channel's tapes (watch them right there or send them to a TV) |
| `/settings` | PIN, bedtime, kids' channels, alerts, and every channel's search, number, hours and mark |

Every page except the TV has the same bar along the top, so Home is always one tap away.
Settings keep one step of undo (`channels.json.bak`).

## On Demand: Rabbit Ears Video

Channel 00, D on a keyboard, Select/View on a controller, or ON DEMAND on the
remote opens the video store. Aisles down the side: Continue watching, New
Releases (newest tapes found), Staff Picks (what you've liked, or a dozen
picked fresh each day), then an aisle per channel. Tapes sit cover-out on the
shelves, with a "23 min in" sticker on ones you stopped. Pick one and it turns
around: the back of the box has the title, year, length, episode, summary and
about-the-show, then **Rent it**, or **Keep watching** / **Be kind, rewind**
(with a VCR rewind) if you'd started it. During playback: pause, ◀ 10 s,
▶ 30 s; Back returns to the store. From the phone, browse or search and tap
to play on the TV, or send a search to the TV.

## Channels in the box

| Ch | Channel | What's special |
| --- | --- | --- |
| 01 | Cable Guide | every channel's now and next, scrolling, with a live preview of a different channel each minute |
| 02 | This Day in TV | only tapes recorded on today's date in past years (widens to the week on quiet days); rebuilds at midnight |
| 03 | Saturday Morning '90s | ad breaks between tapes |
| 04 | Rugrats | Kids profile, signs off at bedtime; episodes start on the half hour |
| 05 | YTV | |
| 06 | Channel 6 Local | a real weekly schedule built from the other channels: cartoons Saturday mornings and weekday mornings, after-school shows, news at six, TGIF on Fridays, Sunday night animation, a movie at nine, late night at eleven |
| 07 | MuchMusic | |
| 08 | Teletoon | Canada's cartoon channel from 1997: shows, bumpers and ads; Kids profile, signs off at bedtime |
| 09 | SNICK & TGIF | |
| 10 | Comedy Central | with The Comedy Network; shows start on the half hour |
| 11 | News '90s | |
| 12 | Movie Night | Superchannel, First Choice, The Movie Network, *Dinner and a Movie*; movies start on the hour or half hour with an "Up next" card |
| 14 | Local Forecast | Amherstview weather (Open-Meteo): live sky, current conditions, next 12 hours, radar loop (RainViewer), local forecast written by Ollama and read by the announcer, 7-day, almanac with moon phase, and a warning screen; music from the Archive |
| 15 | Sunday Night Animation | Simpsons, King of the Hill, Futurama, Family Guy era with the ads; shows start on the half hour |
| 16 | Northern Exposure | the CBS run, 1990–95, episodes on the hour |
| 17 | Bob’s Burgers | episodes start on the half hour |
| 19 | Born in '89 | |
| 21 | '90s Commercials | |
| 23 | After Dark | Teletoon at Night, The Detour, Adult Swim; only on the air 9 PM – 5 AM |
| 25 | Christmas TV | only listed 20 Nov – 2 Jan |
| 99 | My Tapes | everything you've taped, on a loop |

## Remote, keyboard, controller

| Does | Keyboard | Controller | Phone |
| --- | --- | --- | --- |
| Channel up / down | ▲ ▼, PgUp / PgDn | D-pad ▲ ▼ | CH + / CH − |
| Type a channel | 0–9 | | channel list |
| Guide (then ▲ ▼, OK) | G or Enter | Start or A | GUIDE |
| What's on | I or Space | X | WHAT'S ON |
| Back / close | Esc, Backspace | B | BACK |
| Pause / play | P or K | LB | ❚❚ ▶ |
| Rewind 10 s / forward 30 s | ◀ ▶ | D-pad ◀ ▶ | ◀◀, ▶ |
| Back to live | L | RB | LIVE |
| Tape it (to My Tapes) | R | Y | ● REC |
| CRT look on/off | C | | CRT |
| Mute, volume | M, + / − | | MUTE, VOL ± |
| Like / nope this tape | U / N | RT / LT | ▲ LIKE / ▼ NOPE |
| Pop-up facts on/off | V | L3 (stick click) | POP-UPS |
| Announcer on/off | A | | ANNOUNCER |
| Power (back to profiles) | O | | POWER |
| Station bug on/off | B | | |
| On Demand | D | Select / View | ON DEMAND |
| Full screen | F | | |

**Phone remote:** open `/remote` (e.g. `tv.mackenzie.house/remote`) and add
it to your home screen. It lists every TV that's on, shows what it's
playing, and every button above. Name each TV with `/?name=Basement` once.

**Controller:** works in any browser that supports gamepads. In Steam
Gaming Mode, give the browser the "Gamepad" controller layout (not the
keyboard/mouse one) so the buttons reach the page.

## Bedtime

`bedtime` in `channels.json` takes the listed channels off the air every
night: a real station sign-off clip from the Archive (anthem and all), then
colour bars and a tone that fades after ten seconds, until morning. The
guide shows "Off the air". Defaults: 7:30 pm – 6:30 am on the kids' channels.

```json
"bedtime": { "start": "19:30", "end": "06:30", "channels": ["saturday-90s", "ytv"], "signoffQuery": "..." }
```

## Channel 6: a weekly schedule

A `"type": "station"` channel is made of blocks. Each block borrows tapes
(and ads) from other channels, runs on certain days and hours, and opens
with a fresh programme on the hour or half hour, different each day.
Earlier blocks win where they overlap, and a block with no times fills
the gaps. Shows are cut off when the next block starts, like real TV.

```json
{ "id": "local-6", "num": 6, "type": "station", "name": "Channel 6 Local", "blocks": [
  { "name": "Saturday Morning Cartoons", "days": ["sat"], "start": "07:00", "end": "12:00", "from": ["saturday-90s"] },
  { "name": "Six O'Clock News", "start": "18:00", "end": "19:00", "from": ["news-90s"] },
  { "name": "Daytime", "from": ["much", "born-89"] }
] }
```

## TVmaze and Wikipedia

For tapes of TV series, the box works out the show and, where it can, the
episode (Ollama notes the show, season, episode and air date when the upload
says them; episode markers like S03E12, 3x12 and air dates in the title are
read too). TVmaze then supplies the real episode title, air date, network and
summary, and Wikipedia a short "about the show". They appear in the info bar,
On Demand and Behind the Scenes. Shows only match on a close name, so a
cartoon block isn't mistaken for some other series. Movies and ad channels
are skipped. Both services are free with no key; answers are cached.

On **This Day in TV** (channel 02), a television moment from Wikipedia's "on
this day" pops up every three minutes, the same one on every TV.

## Likes, nopes and Tonight's picks

▲ LIKE and ▼ NOPE rate whatever's on. A nope'd tape is dropped from every
channel straight away (the TV flips past it). Votes also go to Ollama when
it reviews new uploads for that channel, so it leans toward what you like.
The Cable Guide shows **Tonight's picks**: liked tapes and tapes on your
favourite channels airing in the next few hours.

## Pop-up facts

V (or POP-UPS on the remote) turns on Pop-Up-Video-style bubbles: up to four
short facts per tape, written by Ollama **only** from the uploader's
description (no outside knowledge, so no made-up trivia). The first pops 40
seconds after you tune in, then one every four minutes. Tapes without a real
description get none. Facts are cached in `data/cache/facts.json`.

## The announcer

A booth announcer reads the Up Next cards ("Coming up at nine on Movie
Night…"), Channel 6's block changes, and says goodnight when the kids'
channels sign off. Ollama writes the lines from the schedule; Piper speaks
them on the box's CPU (the image ships Piper and the `en_US-ryan-high`
voice). The programme ducks under the voice. Without Ollama the line is a
plain template; without Piper it's shown as text only.

```json
"announcer": { "enabled": true, "names": [] }
```

Put the kids' names in `names` and the goodnight is to them by name.

## Make a channel / channel ideas

On the phone remote, **Make a channel** takes a sentence: "a rainy Saturday
at grandma's in 1994", "Christmas Eve 1996", "Much countdowns". Ollama turns
it into an Archive search, the box checks it actually finds tapes (and asks
again for something broader if not), adds it as channel 30+, and the TV tunes
to it while the tapes gather.

**Channel ideas**: once a week (or on LOOK FOR NEW IDEAS) Ollama looks over
the titles the box has found and suggests up to five new channels, with a
line on what it noticed. ADD IT or NO THANKS. Channels you made show a ✕ in
the remote's list to remove them.

## Station marks

Every channel has its own mark: a shape and colour with its call letters,
shown as a faint bug in the corner during shows (B toggles it), next to the
channel number, and in the guide, Cable Guide and phone remote. Change one:

```json
"icon": { "shape": "tv", "color": "#2F6FED", "text": "TOON" }
```

Shapes: `tv` (with rabbit ears), `circle`, `square`, `pill`, `diamond`,
`shield`. Set `"bug": false` on channels whose tapes already have a logo
burned in.

To use a logo image of your own, either drop it in `data/logos/<channel id>.png`
(or `.svg`, `.webp`, `.jpg`), or put its address on the channel and the box
downloads it once:

```json
"logo": "https://…/your-logo.png"
```

Real logos are found for you, in this order (a logo address or your own file
always wins):

1. **Your logo pack.** In Settings → Station logos, paste an Internet Archive
   item that holds channel logos. Files are matched to channels by name, so
   `CA - YTV.png` lands on YTV and `CA - MUCH MUSIC.png` on MuchMusic.
   Canadian and US files win ties.
2. **TMDB** (with your key). Show channels get the show's title logo
   (`"logoShow": "Rugrats"`). Network channels get the network's logo, found
   through shows that aired there:
   `"network": "YTV", "networkShows": ["ReBoot"]`.
   You can still set `"tmdbNetwork": 13` by hand.

The defaults already carry these hints. Progress shows on Behind the Scenes
as "Finding channel logos", and "Refresh titles, summaries & logos" there
looks again. Channels with no match keep their drawn mark.

## The weather channel

Seven screens in rotation, the same moment on every TV: a warning screen when
Environment Canada has one, current conditions (feels-like, wind and gusts,
humidity, dew point, pressure trend, visibility, UV), the next 12 hours as a
chart that draws itself, a two-hour radar loop centred on home, the local
forecast in Environment Canada style (Ollama writes it from the numbers; a
plain version is used until it does), the 7-day, and an almanac with sunrise,
sunset, daylight and the moon. The sky behind matches outside, with rain or
snow falling when it is. The announcer reads the forecast now and then.

Radar is RainViewer's free personal-use feed (zoom 7, their Universal Blue
colours, past two hours). The box fetches each frame once and shares it with
every TV to stay inside their limits.

## Weather alerts

When Environment Canada has a watch or warning in effect for the area, a red
crawl runs across the top of whatever's on: when it's first issued, and
again every 15 minutes while it lasts. It reads the Kingston feed by
default; point `alerts.feed` at another `weather.gc.ca/rss/weather/…` feed,
or set `"alerts": { "enabled": false }`.

## Profiles

The power screen asks who's watching. The Kids profile only sees its
channels (cartoons, YTV, SNICK, Christmas, weather). Set a 4-digit `pin`
on Grown-ups so the kids can't switch over:

```json
"profiles": [
  { "id": "family", "name": "Grown-ups", "pin": "1234" },
  { "id": "kids", "name": "Kids", "channels": ["saturday-90s", "ytv", "snick-tgif", "christmas", "weather"] }
]
```

Remote POWER turns a TV back on with the profile it last had.
`/?autostart&profile=kids` skips the power screen.

## How it feels

The box sounds and moves like a set. The picture opens from a bright line at
power on, with a thump and the faint flyback hum, and collapses to a dot at
power off. Changing channel gives a relay click and a quick vertical roll, and
the picture rolls once more as it locks in. Volume shows the old green bars
(20 steps). Menus tick as you move, chime when you choose and blip on back.
Turn the sounds off in Settings → Household. Motion is skipped when the
device asks for reduced motion.

## CRT mode

C (or the remote's CRT button) adds scanlines, rounded corners, a slight
glow and, now and then, a VHS tracking wobble. Each TV remembers it.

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

## New channels

When a new channel is added to the defaults (each has `"since"`), it joins your
lineup once on the next start, at its usual number if that's free. Remove it
and it stays removed. `lineupVersion` in `channels.json` tracks this.

## Editing channels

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
  "slotMinutes": 30,             // optional: start tapes on the hour/half hour
  "season": { "from": "11-20", "to": "01-02" },  // optional: only list in these dates
  "hours": { "start": "21:00", "end": "05:00" },   // optional: only on the air between these times
  "ai": false,                   // optional: skip the Ollama tidy-up
  "breaks": {                    // optional filler between tapes
    "query": "subject:(commercials) AND year:[1992 TO 2000]",
    "seconds": 90,               // at least this much filler per break
    "maxSeconds": 120            // ignore filler clips longer than this
  }
}
```

`{thisday:1980-2005}` in a query becomes "recorded on today's date in
those years". Special channels: `"type": "weather"` (with `place`, `lat`,
`lon`, `musicQuery`) and `"type": "tapes"` (My Tapes).

Search syntax is the Archive's advanced search; try a query on
archive.org/advancedsearch.php first. `POST /api/channels/<id>/refresh`
re-gathers one channel.

## API

- `GET /api/channels?profile=` · `GET /api/channels/:id/now` · `GET /api/guide?from=&to=&profile=`
- `POST /api/channels/:id/refresh` · `POST /api/reload`
- `GET /api/weather/:id` · `GET /api/alerts`
- `POST /api/ratings {channelId, vote: up|down}` · `GET /api/picks?profile=`
- `GET /api/facts?channelId=` · `GET /api/announce?channelId=&kind=upnext|block|goodnight`
- `POST /api/make-channel {text}` · `DELETE /api/channels/:id` (channels you made)
- `GET /api/ideas` · `POST /api/ideas/refresh` · `POST /api/ideas/:id/accept|dismiss`
- `GET /api/tapes` · `POST /api/tapes {channelId}` · `DELETE /api/tapes/:id`
- `GET /api/profiles` · `POST /api/profiles/:id/unlock {pin}`
- `GET /api/screens` · `POST /api/screens/:id/command {cmd, arg}`
  (`up down tune digit guide info ok back left right mute volup voldown power crt pause rewind forward live tape like nope facts announcer`;
  `tune` takes a channel id, number or name)

**For the rest of the House**

- Hub: `GET /api/house` describes the app (name, icon, version, pages).
- Intercom: `GET /api/whatson` lists every TV and channel and what's on;
  "put on cartoons in the living room" is a `tune` command to that screen.
- Almanac: `GET /api/thisday` lists today's This Day in TV tapes.

## Develop

```sh
npm start     # http://localhost:8790
npm test
```

No dependencies; Node 20+.

## Next up

- Channel builder screen (search the Archive, tick tapes, save)
- Sign-in through the Hub once it has one
- Optional caching of My Tapes on the NAS

The recordings on the Archive are other people's uploads, many of them
copyrighted broadcasts. Keep this a private stream for the house.
