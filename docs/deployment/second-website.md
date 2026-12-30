# A second website on the same server

Only needed when the server should also run a website that has nothing to do with the store. Part 2 is optional.

## Part 1: Add the website

Use this when production is **already running** (`pos-system`, `postgres`, `nginx`, etc.) and you want a **second, unrelated** site on the same server and `docker-compose.yml`.

### What is safe vs dangerous on a live server

| Safe (use these) | Dangerous (do **not** run on production) |
|------------------|--------------------------------------------|
| `docker compose up -d --build other-site-app` | `docker compose down` (stops POS + DB) |
| `docker compose exec nginx nginx -t` | `docker builder prune -af` |
| `docker compose exec nginx nginx -s reload` | `docker images -q \| xargs docker rmi -f` |
| `docker compose restart nginx` (brief; test config first) | `docker system prune -a --volumes` |
| Edit **new** files under `nginx/conf.d/` | Changing `postgres` passwords or `./postgres-data` volume path |
| Add **new** services in compose | A full `--no-cache` rebuild of everything |

`docker compose up -d` only recreates containers whose definition **changed**. If you only **add** a new service and a new nginx config file, existing POS containers usually keep running unchanged.

### Before you change anything

**1. Snapshot configs (on the server):**

```bash
cd ~/production
cp docker-compose.yml docker-compose.yml.bak.$(date +%Y%m%d)
cp -a nginx/conf.d nginx/conf.d.bak.$(date +%Y%m%d)
```

**2. Optional but recommended — database backup (POS only):**

```bash
~/production/backup-db.sh
# or manually:
docker compose exec -T postgres pg_dump -U pos_user pos_db > ~/production/backups/pre-new-site_$(date +%Y%m%d).sql
```

**3. Confirm POS is healthy:**

```bash
cd ~/production
docker compose ps
curl -s -o /dev/null -w "%{http_code}\n" https://pos.yourdomain.com
curl -s -o /dev/null -w "%{http_code}\n" https://api.yourdomain.com
```

### 1.1 Add the new app (separate from `pos-system`)

```bash
mkdir -p ~/production/other-site
cd ~/production/other-site
git clone YOUR_OTHER_REPO_URL .
# Add Dockerfile + .env for the other project (not inside pos-system)
```

Do **not** put unrelated code in `~/production/pos-system` unless it belongs to that monorepo.

### 1.2 Extend `docker-compose.yml` (additive only)

Edit `~/production/docker-compose.yml` and **append** a new service. Example:

```yaml
  other-site-app:
    build:
      context: ./other-site
      dockerfile: Dockerfile
    container_name: other-site-app
    restart: unless-stopped
    environment:
      NODE_ENV: production
    networks:
      - pos-network
```

**Rules:**

- Do **not** remove or rename `postgres`, `backend`, `pos-app`, etc.
- Do **not** change `POSTGRES_PASSWORD` or the `./postgres-data` volume.
- Add the new app name under `nginx` → `depends_on` if you want Compose to start it before nginx (optional).

Give the new app its **own** Postgres service + volume if it needs a database — do not point a random app at `pos_db` unless that is intentional.

### 1.3 Nginx — new file, not edits to POS blocks

Create a **new** config so POS routing stays untouched:

```bash
nano ~/production/nginx/conf.d/other-site.conf
```

```nginx
upstream other_site {
    server other-site-app:3000;
}

server {
    listen 80;
    server_name otherdomain.com www.otherdomain.com;

    location / {
        proxy_pass http://other_site;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Test syntax **before** reloading:

```bash
cd ~/production
docker compose exec nginx nginx -t
```

If `nginx -t` fails, fix the new file only — POS configs were not replaced.

### 1.4 Build and start **only** the new service

```bash
cd ~/production
docker compose build other-site-app
docker compose up -d other-site-app
docker compose ps other-site-app
docker compose logs --tail=50 other-site-app
```

Avoid `docker compose up -d --build` with no service name on the first try; that can rebuild more than you intend. Target the new service name.

### 1.5 Reload Nginx (graceful; POS keeps running)

```bash
docker compose exec nginx nginx -t
docker compose exec nginx nginx -s reload
```

If reload fails, restore nginx configs from backup:

```bash
rm ~/production/nginx/conf.d/other-site.conf
docker compose exec nginx nginx -s reload
```

**Only** use `docker compose restart nginx` if reload is not enough. Expect a few seconds where new connections to port 80/443 may wait.

### 1.6 DNS and HTTPS for the new domain

1. Add DNS **A** records for `otherdomain.com` (and `www` if needed) → same server IP as POS.
2. For a **new** certificate, nginx must release port 80 briefly (same as in [First install](first-install.md#8-https)):

```bash
cd ~/production
docker compose stop nginx
sudo certbot certonly --standalone -d otherdomain.com -d www.otherdomain.com
sudo cp -r /etc/letsencrypt/* ~/production/certbot/conf/
```

3. Add HTTPS `server` blocks to `other-site.conf` (copy the pattern from [First install](first-install.md#8-https)).
4. Start nginx again:

```bash
docker compose start nginx
docker compose exec nginx nginx -t
docker compose exec nginx nginx -s reload
```

POS HTTPS is unaffected as long as you did not edit `pos-system.conf` server blocks.

### 1.7 Verify POS still works, then the new site

```bash
# POS (existing)
curl -sI https://pos.yourdomain.com | head -1
curl -sI https://api.yourdomain.com | head -1

# New site
curl -sI http://otherdomain.com | head -1
curl -sI https://otherdomain.com | head -1

docker compose ps
```

### Rollback (if something goes wrong)

```bash
cd ~/production
docker compose stop other-site-app
docker compose rm -f other-site-app   # removes only the new container
rm nginx/conf.d/other-site.conf
docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload
# Restore compose from backup if needed:
# cp docker-compose.yml.bak.YYYYMMDD docker-compose.yml
```

POS containers and `postgres-data` are untouched if you followed the “additive only” rules.

### Checklist (print and tick off)

- [ ] Backed up `docker-compose.yml` and `nginx/conf.d`
- [ ] Backed up `pos_db` (if using POS database)
- [ ] New code lives in `~/production/other-site` (not inside `pos-system`)
- [ ] Compose changes are **new services only**; postgres volume/password unchanged
- [ ] New nginx file in `conf.d/`; `nginx -t` passes
- [ ] `docker compose up -d other-site-app` (not full teardown/rebuild)
- [ ] `nginx -s reload` (not unnecessary `down`)
- [ ] POS URLs tested after each nginx change
- [ ] New domain DNS + SSL added separately

## Part 2: Rename the Docker network, and use profiles

Use this when you want a generic network name (e.g. `production-network` instead of `pos-network`) and/or optional stacks (e.g. turn the second website on/off with `--profile`).

### 2.1 Rename the network (concept)

Docker **cannot rename** a network in place. You:

1. Create a **new** network.
2. Point `docker-compose.yml` at it.
3. Recreate containers so they join the new network.
4. Remove the old network when nothing uses it.

**Data is safe:** `postgres-data` is a volume mount, not tied to the network name. Renaming the network does not delete the database.

### 2.2 Greenfield (new server, not live yet)

In `docker-compose.yml` from [First install](first-install.md#5-docker-compose), use `production-network` everywhere:

```bash
docker network create production-network
```

In `docker-compose.yml`, every service:

```yaml
    networks:
      - production-network
```

And at the bottom:

```yaml
networks:
  production-network:
    external: true
```

### 2.3 Live server migration (`pos-network` → `production-network`)

Plan a **short maintenance window** (a few minutes). Containers must be recreated to change networks; nginx may restart.

**1. Backup**

```bash
cd ~/production
cp docker-compose.yml docker-compose.yml.bak.$(date +%Y%m%d)
docker compose exec -T postgres pg_dump -U pos_user pos_db > backups/pre-network-rename.sql
```

**2. Create the new network (keep the old one running)**

```bash
docker network create production-network
docker network ls | grep production
```

**3. Edit `docker-compose.yml`**

Replace every `pos-network` with `production-network` (service `networks:` lists **and** the `networks:` key at the bottom).

**4. Recreate stack onto the new network**

```bash
cd ~/production
docker compose up -d
```

Compose recreates services whose network attachment changed. Watch:

```bash
docker compose ps
docker compose logs --tail=30 backend nginx
curl -sI https://pos.yourdomain.com | head -1
```

**5. Remove the old network (only when empty)**

```bash
docker network inspect pos-network --format '{{len .Containers}}'
# Must print 0 before removal:
docker network rm pos-network
```

If removal fails, a container is still attached — run `docker compose ps` and `docker network inspect pos-network`.

**6. Update scripts/cron** that mention `pos-network`.

**Rollback:** restore `docker-compose.yml.bak`, `docker compose up -d`, ensure `pos-network` still exists (`docker network create pos-network` if needed).

### 2.4 Compose profiles (optional second site)

**Profiles** control which services start when you run `docker compose up`. Services **without** a `profiles` key always start (your POS stack). Services **with** `profiles` start only when that profile is enabled.

#### Example `docker-compose.yml` structure

```yaml
services:
  postgres:
    # no profiles → always runs
    networks:
      - production-network

  backend:
    networks:
      - production-network

  pos-app:
    networks:
      - production-network

  inventory-app:
    networks:
      - production-network

  super-admin-app:
    networks:
      - production-network

  nginx:
    depends_on:
      - backend
      - pos-app
      - inventory-app
      - super-admin-app
      # Do NOT list profile-only apps here — nginx would fail if profile is off
    networks:
      - production-network

  other-site-app:
    profiles: ["other-site"]
    build:
      context: ./other-site
      dockerfile: Dockerfile
    container_name: other-site-app
    restart: unless-stopped
    networks:
      - production-network

networks:
  production-network:
    external: true
```

Optional database for the other site (also profiled):

```yaml
  other-site-postgres:
    profiles: ["other-site"]
    image: postgres:15-alpine
    volumes:
      - ./other-postgres-data:/var/lib/postgresql/data
    networks:
      - production-network
```

#### Commands

| Goal | Command |
|------|---------|
| POS only (default) | `docker compose up -d` |
| POS + other site | `docker compose --profile other-site up -d` |
| Build only other site | `docker compose --profile other-site build other-site-app` |
| Start only other site | `docker compose --profile other-site up -d other-site-app` |
| Stop other site, keep POS | `docker compose stop other-site-app` |
| Stop and remove other site container | `docker compose --profile other-site rm -sf other-site-app` |

**Important:** If you previously started `other-site-app` **without** a profile, adding `profiles: ["other-site"]` later means a plain `docker compose up -d` will **not** stop that container automatically — stop/remove it once, then use `--profile other-site` going forward.

#### Enable profile by default (optional)

Create `~/production/.env` next to compose (Compose loads it automatically):

```env
COMPOSE_PROFILES=other-site
```

Then `docker compose up -d` always includes the `other-site` profile. Remove the line or set empty to go back to POS-only defaults.

#### Nginx with a profiled app

- Keep POS routing in `pos-system.conf`.
- Put the other domain in `other-site.conf` with `proxy_pass` to `other-site-app:3000`.
- When the profile is **off**, do not reload nginx to that upstream, or nginx will error if something requests that vhost while the container is down. Options:
  - Leave the vhost file in place only when the other site is running, **or**
  - Use a static “503 maintenance” `server` block when the app is stopped.

Reload after starting the profiled app:

```bash
docker compose --profile other-site up -d other-site-app
docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload
```

### 2.5 Order of operations on a running server

Recommended sequence:

1. **Part 1** — add `other-site` (and nginx vhost) if not done yet; verify POS.
2. **Part 2.3** — rename network during a maintenance window.
3. **Part 2.4** — add `profiles: ["other-site"]` to optional services; use `--profile other-site` when you want them up.

Doing network rename and profile changes in **one** edit is fine, but test POS URLs after `docker compose up -d` before deleting `pos-network`.

### 2.6 Quick reference

```bash
# Networks
docker network create production-network
docker network ls
docker network inspect production-network

# Profiles
docker compose config --profiles          # list profile names
docker compose --profile other-site ps
docker compose --profile other-site up -d other-site-app
```
