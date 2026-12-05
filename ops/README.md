# Operations

The backend runs on a shared VPS (`ssh kordaen`) as the Docker Compose project `whistle` in `/home/ubuntu/whistle`.
Other projects live on the same host. Whistle only ever touches its own directory, the `whistle-*` containers, the
`whistle-data` volume and one site block in the shared Caddyfile.

| Container | Memory limit | Ports (container only) | Networks |
|---|---|---|---|
| `whistle-api` | 160m | 8080 | `whistle`, `compose_default` |
| `whistle-publisher` | 192m | 8788 internal HTTP, 8787 truth WS | `whistle` |
| `whistle-recorder` | 192m | none | `whistle` |
| `whistle-bots` | 160m | none | `whistle` |
| `whistle-backup` | 32m | none | none |

No host ports are published. TLS terminates in the shared Caddy (`compose-caddy-1`), which reaches the API as
`whistle-api:8080` over the external network `compose_default`. Public base URL:
`https://whistle-api.158.220.85.120.sslip.io/v1`. sslip.io resolves that name to 158.220.85.120, so no DNS record is
needed.

The SQLite database (WAL) lives at `/data/whistle.sqlite` on the `whistle-data` volume. `deployments/testnet.json` and
`data/` are mounted read-only. Logs are JSON on stdout, rotated by Docker at 10 MB x 3 files per container.
`restart: unless-stopped` brings the stack back after a reboot because dockerd starts on boot.

## Deploy or update the backend

From the repo root on your machine:

```bash
scripts/deploy-vps.sh             # syncs the image inputs, uploads .env with mode 600, builds, starts
scripts/deploy-vps.sh --skip-env  # same, keeps the .env already on the VPS
```

The script checks free memory, disk and the `compose_default` network first, then rsyncs only what the images need
(no `.env`, `internal/`, `node_modules`, `contracts/`, `.next`).

## Add the API site to the shared Caddy (once)

The shared Caddyfile belongs to another project. Back it up, append the Whistle block, validate, then reload.
Append and restore with shell redirection, never `mv` or `sed -i`: the file is bind-mounted into the Caddy container
and a new inode would not be seen by it.

```bash
ssh kordaen
CADDYFILE=/home/ubuntu/blindcount/infra/compose/Caddyfile
BACKUP="${CADDYFILE}.bak.$(date -u +%Y%m%dT%H%M%SZ)"
cp -p "$CADDYFILE" "$BACKUP"

grep -q 'whistle-api.158.220.85.120.sslip.io' "$CADDYFILE" \
  || { printf '\n'; cat /home/ubuntu/whistle/ops/Caddyfile.whistle; } >> "$CADDYFILE"

docker exec compose-caddy-1 caddy validate --config /etc/caddy/Caddyfile
docker exec compose-caddy-1 caddy reload --config /etc/caddy/Caddyfile
```

Check it:

```bash
curl -fsS https://whistle-api.158.220.85.120.sslip.io/v1/healthz
curl -N https://whistle-api.158.220.85.120.sslip.io/v1/stream   # events should arrive one by one
```

`flush_interval -1` makes Caddy flush every write, so SSE events are not buffered. Current Caddy releases also skip
gzip for `text/event-stream`. If the shared Caddy is older and the stream arrives in bursts, replace `encode gzip`
with an encoder limited to JSON:

```caddyfile
encode {
	gzip
	match {
		header Content-Type application/json*
	}
}
```

### Roll back the Caddy change

If `validate` fails, or the reload breaks another site, restore the backup in place and reload:

```bash
cat "$BACKUP" > "$CADDYFILE"
docker exec compose-caddy-1 caddy validate --config /etc/caddy/Caddyfile
docker exec compose-caddy-1 caddy reload --config /etc/caddy/Caddyfile
```

## Day-to-day

```bash
cd /home/ubuntu/whistle
docker compose -f ops/docker-compose.yml ps
docker compose -f ops/docker-compose.yml logs -f --tail 100 whistle-publisher
docker stats --no-stream whistle-api whistle-publisher whistle-recorder whistle-bots whistle-backup
docker compose -f ops/docker-compose.yml restart whistle-bots
docker compose -f ops/docker-compose.yml down            # stops Whistle only, keeps the volume
```

## Backups

`whistle-backup` runs `sqlite3 .backup` every day at 03:30 UTC (safe while the services write under WAL), gzips the
copy into `/home/ubuntu/whistle/backups/` and keeps 7 days. It runs as uid 1000, so the `backups/` directory must be
writable by that uid (the deploy script creates it as `ubuntu`).

```bash
# Take one now
docker compose -f ops/docker-compose.yml run --rm whistle-backup --now

# Restore: stop the writers, replace the file on the volume, start again
docker compose -f ops/docker-compose.yml stop whistle-api whistle-publisher whistle-recorder whistle-bots
gunzip -c backups/whistle-<stamp>.sqlite.gz > /tmp/whistle.sqlite
docker run --rm -v whistle-data:/data -v /tmp/whistle.sqlite:/restore.sqlite:ro alpine:3.23 \
  sh -c 'rm -f /data/whistle.sqlite-wal /data/whistle.sqlite-shm && cp /restore.sqlite /data/whistle.sqlite && chown 1000:1000 /data/whistle.sqlite'
docker compose -f ops/docker-compose.yml start whistle-api whistle-publisher whistle-recorder whistle-bots
```

## Local three-chain harness

`scripts/local-up.sh` starts Anvil for Unichain Sepolia (8545, chain 1301), Lasna (8546, chain 5318007) and Base
Sepolia (8547, chain 84532), deploys the contracts with `contracts/script/DeployLocal.s.sol` into
`deployments/local.json`, and starts the test delivery process (`services/harness`). It writes a local env file with
Anvil test accounts and prints its path. `scripts/local-down.sh` stops everything. This harness tests contract wiring
only and is never used for evidence or the demo.
