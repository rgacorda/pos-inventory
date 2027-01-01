# Updating, backup, and restore

For a store that is already running. Run every command from `~/production`.

> **Never run these on a live server:** `docker compose down -v`, `docker system prune --volumes`, `git clean`, or anything that deletes `postgres-data`. They delete the store's data.

## Which steps you need

`migration-production-update.sql` in the project folder brings the database of any store up to date, from the version of 10 December 2026 on. Check whether yours needs it:

```bash
docker compose exec -T postgres psql -U pos_user -d pos_db -c "SELECT name FROM migrations ORDER BY timestamp"
```

| The list | What to do |
| --- | --- |
| has `ProductBundles1798761600000` | Follow all steps, but skip the two commands with `migration-production-update.sql` |
| does not have it, or the table does not exist | Follow all steps |

Always make the backup, and always update the backend before the other apps.

## Update a live store

### 1. Check the server (changes nothing)

```bash
cd ~/production
docker compose ps
df -h .
docker compose exec -T postgres psql -U pos_user -d pos_db -c "SELECT pg_size_pretty(pg_database_size('pos_db'))"
git -C pos-system log -1 --format='%h %ad %s'
git -C pos-system status --short
docker compose exec -T backend sh -c 'echo "sync=${TYPEORM_SYNCHRONIZE:-not set}"; ls uploads/receipts | wc -l'
docker inspect -f '{{range .Mounts}}{{.Source}} -> {{.Destination}}{{"\n"}}{{end}}' pos-backend
```

Free space should be at least three times the database size. `sync` should be `not set`. If it is `true`, remove `TYPEORM_SYNCHRONIZE` from `docker-compose.yml` once this update is finished.

These must all return no rows. The backend does not start while duplicates exist:

```bash
docker compose exec -T postgres psql -U pos_user -d pos_db <<'SQL'
SELECT "organizationId", sku, count(*) FROM products GROUP BY 1,2 HAVING count(*) > 1;
SELECT "organizationId", "orderNumber", count(*) FROM orders GROUP BY 1,2 HAVING count(*) > 1;
SELECT "organizationId", email, count(*) FROM users GROUP BY 1,2 HAVING count(*) > 1;
SQL
```

### 2. Save the receipt photos

The backend writes to `/app/apps/backend-api/uploads`. If step 1 does not list that path as a mount destination, the photos are inside the container and are lost when it is replaced:

```bash
mkdir -p pos-system/apps/backend-api/uploads
docker cp pos-backend:/app/apps/backend-api/uploads/. pos-system/apps/backend-api/uploads/
cp docker-compose.yml docker-compose.yml.before-upgrade
nano docker-compose.yml
```

Change the backend volume to `./pos-system/apps/backend-api/uploads:/app/apps/backend-api/uploads`.

### 3. Keep the running version, then build the new one

Building does not stop the store:

```bash
docker tag "$(docker inspect -f '{{.Image}}' pos-backend)" pos-backend:before-upgrade
git -C pos-system fetch origin
git -C pos-system checkout BRANCH_TO_DEPLOY
git -C pos-system pull --ff-only
docker compose build backend
```

### 4. Practice on a copy

The live database is only read:

```bash
mkdir -p backups
docker compose exec -T postgres pg_dump -U pos_user -Fc pos_db > backups/practice.dump
docker compose exec -T postgres createdb -U pos_user pos_rehearsal
docker compose exec -T postgres pg_restore -U pos_user -d pos_rehearsal --exit-on-error < backups/practice.dump
docker compose exec -T postgres psql -U pos_user -d pos_rehearsal < pos-system/migration-production-update.sql
docker compose run -d --no-deps --name practice backend sh -c 'DATABASE_URL="${DATABASE_URL%/*}/pos_rehearsal" exec node dist/main'
docker logs -f practice
```

The migration must print `MIGRATION OK`. Then wait for `Backend API running` and press Ctrl+C, which only stops showing the log. If either shows an error, do not continue. The live store has not changed. Afterwards, remove only the practice backend and the copy:

```bash
docker rm -f practice
docker compose exec -T postgres dropdb -U pos_user pos_rehearsal
```

### 5. Upgrade at a quiet time

Registers keep selling offline while the backend is stopped:

```bash
cat > check.sql <<'SQL'
SELECT (SELECT count(*) FROM products) products, (SELECT sum(price) FROM products) prices,
       (SELECT count(*) FROM orders) orders, (SELECT sum("totalAmount") FROM orders) sales,
       (SELECT count(*) FROM order_items) sale_lines, (SELECT sum(amount) FROM payments) payments;
SQL
docker compose stop backend
docker cp pos-backend:/app/apps/backend-api/uploads/. pos-system/apps/backend-api/uploads/
docker compose exec -T postgres psql -U pos_user -d pos_db < check.sql | tee before.txt
docker compose exec -T postgres pg_dump -U pos_user -Fc pos_db > backups/before-upgrade.dump && echo BACKUP OK
docker compose exec -T postgres pg_restore --list < backups/before-upgrade.dump | grep -c 'TABLE DATA'
ls -lh backups/before-upgrade.dump
```

Continue only after `BACKUP OK`, and copy the file off the server. Then update the database:

```bash
docker compose exec -T postgres psql -U pos_user -d pos_db < pos-system/migration-production-update.sql
```

It keeps all data, and must print `MIGRATION OK`. On any error nothing was changed: stop here and start the old backend again with `docker compose start backend`. After `MIGRATION OK`:

```bash
docker compose up -d --no-deps backend
docker compose logs -f backend
```

After `Backend API running`, press Ctrl+C and compare:

```bash
docker compose exec -T postgres psql -U pos_user -d pos_db < check.sql | tee after.txt
docker compose exec nginx nginx -s reload
```

Products, prices, and payments must match. Orders and sale lines can only go up, from registers that reconnected.

### 6. Update the other apps, one at a time

```bash
docker compose build inventory-app && docker compose up -d --no-deps inventory-app
docker compose build pos-app && docker compose up -d --no-deps pos-app
docker compose build super-admin-app && docker compose up -d --no-deps super-admin-app
docker compose exec nginx nginx -s reload
```

Registers still on the old POS version keep working.

### What the SQL file changes

It adds tables and columns, and stock below zero becomes 0. Running it again is safe, also after an earlier copy of it. The old quantities are kept in the `stock_negative_resets` table. No table, column, or row is deleted. The backend makes the same changes at startup if the SQL file was skipped.

### Going back

Prefer fixing the new version. An older backend must not run on the upgraded database: stock can no longer go below zero there, so it would fail to save sales that are short on stock. If you must go back, follow [Restore](#restore), and start the old version with:

```bash
docker tag pos-backend:before-upgrade "$(docker inspect -f '{{.Config.Image}}' pos-backend)"
docker compose up -d --no-deps --no-build backend
```

## Backup

Create the script:

```bash
nano ~/production/backup-db.sh
```

Add:

```bash
#!/bin/bash
BACKUP_DIR="/home/yourusername/production/backups"
DATE=$(date +%Y%m%d_%H%M%S)
mkdir -p $BACKUP_DIR

# Cron starts in the home folder, where Docker Compose finds no configuration.
cd /home/yourusername/production || exit 1

FILE="$BACKUP_DIR/pos_db_$DATE.dump"
if ! docker compose exec -T postgres pg_dump -U pos_user -Fc pos_db > "$FILE"; then
  rm -f "$FILE"
  echo "BACKUP FAILED $DATE"
  exit 1
fi

# Keep only last 7 days of backups
find "$BACKUP_DIR" -name "pos_db_*.dump" -mtime +7 -delete

echo "Backup completed: $FILE"
```

Make it executable:

```bash
chmod +x ~/production/backup-db.sh
```

Run it every night at 2 AM:

```bash
crontab -e
```

Add:

```
0 2 * * * /home/yourusername/production/backup-db.sh >> /home/yourusername/production/backup.log 2>&1
```

Copy the backups to another place as well. A backup on the same disk is lost together with it.

## Restore

Restore into a new database, then swap the names. The current database is kept as `pos_db_replaced`. Sales uploaded after the backup are only in that one.

```bash
cd ~/production
docker compose stop backend
docker compose exec -T postgres createdb -U pos_user pos_db_restored
docker compose exec -T postgres pg_restore -U pos_user -d pos_db_restored --exit-on-error < backups/before-upgrade.dump

# Only if the restore finished without errors
docker compose exec -T postgres psql -U pos_user -d postgres -v ON_ERROR_STOP=1 \
  -c 'ALTER DATABASE pos_db RENAME TO pos_db_replaced' \
  -c 'ALTER DATABASE pos_db_restored RENAME TO pos_db'

docker compose start backend
```
