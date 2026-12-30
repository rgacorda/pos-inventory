# POS & Inventory

A point of sale that keeps working without internet, with inventory, prices, and reports for one or more stores.

| App | What it is | Local address |
| --- | --- | --- |
| [Backend API](apps/backend-api) | The only one that writes to the database. NestJS and PostgreSQL | http://localhost:3000 |
| [POS](apps/pos) | The cash register. Works offline and sends its sales later | http://localhost:3001 |
| [Inventory](apps/inventory) | Products, stock, prices, orders, and reports of a store | http://localhost:3002 |
| [Super Admin](apps/super-admin) | Creates stores and manages their subscriptions | http://localhost:3003 |

## Quick start

You need Node.js 20 or newer and PostgreSQL 15 or newer.

```bash
npm install
npx turbo run build --filter='./packages/*'
cp apps/backend-api/.env.example apps/backend-api/.env   # then set DATABASE_URL
npm run seed                                             # creates the Super Admin account
npm run dev
```

[Getting started](docs/getting-started.md) explains each step, how to create the first store, and how to run the tests.

## Documentation

| I want to | Read |
| --- | --- |
| Run it on my computer | [Getting started](docs/getting-started.md) |
| Understand how it is built | [Architecture](docs/architecture.md) |
| Know what each page does | [Features](docs/features.md) |
| Call the API | [API reference](docs/api-reference.md) |
| Change the database | [Database](docs/database.md) |
| Know what works without internet | [Offline POS](docs/offline.md) |
| Write code that fits in | [Conventions](docs/conventions.md) |
| See what is still missing | [Roadmap](docs/roadmap.md) |
| Set up a new server | [First install](docs/deployment/first-install.md) |
| **Update a live store** | [Updating, backup, and restore](docs/deployment/updating.md) |
| Fix a problem on the server | [Operations](docs/deployment/operations.md) |

## Rules that must hold

- A finished sale is never refused.
- The apps never write to the database directly, only through the API.
- The backend decides how much stock there is. A register only has a copy.
- Everybody only sees the data of their own store.

The reasons, and the rest of the rules, are in [Architecture](docs/architecture.md#rules-that-must-hold).
