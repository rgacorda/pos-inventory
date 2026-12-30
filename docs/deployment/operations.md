# Operations

Daily commands and troubleshooting for a running server. Run them from `~/production`.

To install a new version, follow [Updating](updating.md).

## Daily commands

| Goal | Command |
| --- | --- |
| See what is running | `docker compose ps` |
| Follow the log of one service | `docker compose logs -f backend` |
| Restart one service | `docker compose restart backend` |
| Start everything | `docker compose up -d` |
| Open the database | `docker compose exec postgres psql -U pos_user -d pos_db` |
| Check and reload Nginx | `docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload` |
| Memory and CPU in use | `docker stats --no-stream` |
| Free disk space | `df -h .` |

The services are `postgres`, `backend`, `pos-app`, `inventory-app`, `super-admin-app`, and `nginx`.

`docker compose down` stops the whole store. Restart a single service instead whenever that is enough.

## Troubleshooting

### A service does not start

```bash
docker compose ps
docker compose logs --tail=50 backend
```

| The log says | What to do |
| --- | --- |
| `relation "products" does not exist` | The database is empty. Follow [Start everything](first-install.md#7-start-everything) |
| `Duplicate SKUs inside one organization`, or the same for order numbers or emails | Find and correct them with the check in [Updating, step 1](updating.md#1-check-the-server-changes-nothing) |
| `password authentication failed` | The password in `DATABASE_URL` is not the one the database was created with. Changing `POSTGRES_PASSWORD` later does not change it |
| `port is already allocated` | Something else uses the port. Find it with `sudo ss -ltnp` |

### The API does not answer

It is up when this prints `200`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://api.yourdomain.com
```

If not, look at the backend first, then at Nginx:

```bash
docker compose logs --tail=50 backend
docker compose exec nginx nginx -t
docker compose logs --tail=50 nginx
```

`502 Bad Gateway` means that Nginx works but the app behind it does not. If the app was just recreated, reload Nginx.

### The apps open but show no data

They were probably built with the wrong API address. Check `.env.production` in the app's folder, then [build that app again](updating.md#6-update-the-other-apps-one-at-a-time).

### A build fails or uses old files

Build the one service again from the start. The store keeps running:

```bash
docker compose build --no-cache backend
docker compose up -d --no-deps backend
```

### "Network declared as external, but could not be found"

Create the network that is named at the end of `docker-compose.yml`:

```bash
docker network create pos-network
docker compose up -d
```

### A domain does not open

```bash
nslookup api.yourdomain.com
docker compose exec nginx grep server_name /etc/nginx/conf.d/pos-system.conf
```

The first must show the address of the server, and the second must list the domain.

### The certificate has expired

```bash
sudo certbot certificates
sudo ~/production/renew-certs.sh
```

If the first command shows a valid certificate but the browser does not, the new one was not copied to `certbot/conf`. The script in [Renew the certificates](first-install.md#renew-the-certificates) copies it.

### The disk is full

```bash
docker system df
docker builder prune
docker image prune
```

Never add `--volumes`. Also look for old files in `backups`.

## Optional improvements

**Smaller answers from the API.** Add this at the top of `pos-system.conf`:

```nginx
gzip on;
gzip_vary on;
gzip_min_length 1024;
gzip_types application/json;
```

**A limit on memory.** Add this to a service in `docker-compose.yml`:

```yaml
    deploy:
      resources:
        limits:
          cpus: '1.0'
          memory: 1G
```

Do not add caching rules for `.js` or `.css` files in Nginx. The apps already send the right ones, and a wrong one can keep registers on an old version.

## Security checklist

- [ ] Only ports 22, 80, and 443 are open in the firewall and the router
- [ ] SSH accepts keys only, and root cannot sign in
- [ ] Fail2Ban is running
- [ ] The database has no `ports:` in `docker-compose.yml`
- [ ] The database password and `JWT_SECRET` are long, random, and not in Git
- [ ] The Super Admin password was changed after the first sign-in
- [ ] Every domain uses HTTPS, and the certificates renew by themselves
- [ ] The database is backed up every night, with a copy in another place
- [ ] Ubuntu is updated regularly
- [ ] Ports 3000 to 3003 cannot be reached from outside

About the last one: Docker opens the ports in `docker-compose.yml` **past the firewall**. Once Nginx works, nobody needs them from outside. Put `127.0.0.1:` in front, for example `"127.0.0.1:3000:3000"`.
