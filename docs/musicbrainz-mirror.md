# Using a local MusicBrainz mirror

Amberwave looks up albums, editions, tracks and credits at MusicBrainz. The public server at musicbrainz.org allows about
**one request per second per IP address** and answers with `503` when it is busy. For large libraries (hundreds of
thousands of files) that is slow, and background matching can run into the limit all the time.

With your own **MusicBrainz mirror** Amberwave asks your copy instead: no rate limit, no waiting between requests, and the
requests never leave your network. Since **0.9.1-beta.22**, Amberwave detects a mirror and drops its 1.1-second pause between
requests (the pause stays in place for musicbrainz.org).

Code: `mb_basis()`, `mb_eigener_server()` and `mb_takt_warten()` in `app/includes/musicbrainz.php`; setting
`musicbrainz_server` in `app/includes/einstellungen.php`.

---

## 1. What you need

The official project is [metabrainz/musicbrainz-docker](https://github.com/metabrainz/musicbrainz-docker). Amberwave needs the
mirror **with search indexes** – matching uses the search API (`/ws/2/release?query=…`). Requirements according to that project:

| | with search (needed) | without search |
|---|---|---|
| Disk | 350 GB | 100 GB |
| RAM | 16 GB | 4 GB |
| CPU | 16 threads, x86-64 | 2 threads |

You also need a free **MetaBrainz access token** for replication (hourly updates): create an account at
metabrainz.org and request a token for non-commercial use.

Search indexes are not part of replication. Download the pre-built ones (about 60 GB) or build them yourself (about
4½ hours with 16 threads and 16 GB RAM).

## 2. Set up the mirror

Follow the README of musicbrainz-docker. In short:

```sh
git clone https://github.com/metabrainz/musicbrainz-docker.git
cd musicbrainz-docker
admin/configure add replication          # keep the mirror up to date
admin/set-replication-token              # paste your MetaBrainz token
docker compose build
docker compose run --rm musicbrainz createdb.sh -fetch
docker compose up -d
# search indexes: download the pre-built ones or build them, see the README ("Build search indexes")
```

The web server listens on port **5000** by default. Check that the API answers, from the machine that runs Amberwave:

```sh
curl "http://192.168.1.10:5000/ws/2/release?query=release:%22OK%20Computer%22&fmt=json&limit=1"
```

You should get JSON with a `releases` list. An empty list usually means the search indexes are missing.

> **Unraid:** musicbrainz-docker is a Docker Compose project, not a single container from Community Apps. Use the
> Compose Manager plugin or a shell. Put it on a disk/pool with enough space; the database grows over time.

## 3. Point Amberwave to the mirror

**In the app (recommended):** Settings → Services → Metadata → **MusicBrainz server**, enter the address of your mirror,
e.g. `http://192.168.1.10:5000`. `/ws/2` is added automatically. Saving applies it at once, no restart.

**Or in `.env`:**

```
MUSICBRAINZ_URL=http://192.168.1.10:5000/ws/2
```

A value saved in the app wins over `.env`. Leave both empty to use musicbrainz.org again.

Use the address under which the mirror is reachable **from the Amberwave container**: the LAN IP of the host, or the
container name if both run in the same Docker network (`http://musicbrainz:5000`). `localhost` points to the Amberwave
container itself and does not work.

## 4. What changes – and what does not

- **Faster matching:** no 1.1-second pause between requests, no `503`/rate-limit errors. The cache (24 h for searches, up to
  7 days for details) still applies; changing the server starts with an empty cache because the address is part of the key.
- **Covers** are not part of the mirror. They still come from the Cover Art Archive on the internet (`COVERART_URL`).
- **AcoustID** (recognition by sound) still uses acoustid.org with its own limits.
- **Links** like “view on MusicBrainz” still open musicbrainz.org.
- **Data age:** the mirror is as fresh as its last replication (normally hourly). Edits you just made on musicbrainz.org
  show up after the next replication.
- **Statistics:** Settings → “Requests to services” lists the mirror under its host name, separate from musicbrainz.org.

## 5. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| “MusicBrainz is not responding (status 0)” | Address not reachable from the container – check IP/port, firewall, and that the mirror is running (`docker compose ps`). |
| Search finds nothing, but `/ws/2/release/<mbid>` works | Search indexes missing or still being built. |
| Results are outdated | Replication not running – check the token (`admin/set-replication-token`) and the `musicbrainz` container logs. |
| Still slow | Make sure the setting really points to the mirror (Settings → Services); the mirror needs enough RAM for Solr. |
