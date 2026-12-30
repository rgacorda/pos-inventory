# Getting started

Run the whole system on your own computer.

## You need

- Node.js 20 or newer, with npm
- PostgreSQL 15 or newer, installed or in Docker

## 1. Install

From the project folder:

```bash
npm install
npx turbo run build --filter='./packages/*'
```

The second command builds the shared packages. The apps cannot start without them, and a fresh clone does not include them.

## 2. Create the database

With PostgreSQL installed:

```bash
createdb pos_dev
```

Or with Docker:

```bash
docker run -d --name pos-dev-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=pos_dev \
  -p 127.0.0.1:5432:5432 postgres:15-alpine
```

## 3. Settings

```bash
cp apps/backend-api/.env.example apps/backend-api/.env
```

Set `DATABASE_URL` in the new file, for example `postgresql://postgres:postgres@localhost:5432/pos_dev`.

| Setting | Needed | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | yes | Where the database is |
| `JWT_SECRET` | yes on a server | Signs the sign-in tokens. Use a long random text |
| `JWT_EXPIRES_IN` | no | How long a sign-in lasts. Default `7d` |
| `PORT` | no | Port of the API. Default `3000` |
| `NODE_ENV` | yes | `development` creates and changes tables from the code by itself. Use `production` on a server |
| `APP_TIMEZONE` | no | Time zone that reports use for days and hours. Default `Asia/Manila` |
| `TYPEORM_SYNCHRONIZE` | no | `true` creates tables from the code in production too. Only for the [first start of a new server](deployment/first-install.md#7-start-everything) |

The apps call the API at `http://localhost:3000`. To use another address, set `NEXT_PUBLIC_API_URL` in `.env.local` in the app's folder.

## 4. Start

```bash
npm run dev
```

| App | Address | Start only this one |
| --- | --- | --- |
| Backend API | http://localhost:3000 | `npm run dev:backend` |
| POS | http://localhost:3001 | `npm run dev:pos` |
| Inventory | http://localhost:3002 | `npm run dev:inventory` |
| Super Admin | http://localhost:3003 | `npm run dev:super-admin` |

The API has started when http://localhost:3000 shows `Hello World!`.

## 5. Create the first store

The database starts empty, and there are no demo stores.

1. Create the Super Admin account. It does nothing if the account already exists:

   ```bash
   npm run seed
   ```

   Its email and password are at the top of [seed.ts](../apps/backend-api/src/seed.ts).
2. Sign in to Super Admin and create an organization. This also creates its first admin.
3. If you did not choose a password for that admin, the API prints a temporary one in its log.
4. Sign in to Inventory as that admin. You are asked to choose a new password.
5. In Inventory, add a terminal, some products, and a cashier.
6. Sign in to POS and choose the terminal.

## Tests

```bash
cd apps/backend-api
npm test
```

The end-to-end tests need a real PostgreSQL database and **delete everything in it**, so give them their own. They are skipped unless the database name contains `test`:

```bash
createdb pos_test
export TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pos_test
DATABASE_URL=$TEST_DATABASE_URL npm run test:e2e -- --runInBand --forceExit
```

- `--runInBand` is needed because the test files share that database.
- `--forceExit` ends the run. Without it, one older test keeps it open after everything has passed.
- Setting `DATABASE_URL` as well keeps the one test without its own setting away from your development database.
- Add a name to run one file, for example `npm run test:e2e -- pricing.e2e`.

Check types and style before committing:

```bash
npx tsc --noEmit -p apps/backend-api
npx tsc --noEmit -p apps/inventory
npx tsc --noEmit -p apps/pos
```

## Start over with an empty database

This deletes every store, product, and sale in the database. Check the name twice, and never run it on a live server:

```bash
dropdb pos_dev && createdb pos_dev
```
