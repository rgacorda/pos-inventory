# Backend API

NestJS, TypeORM, and PostgreSQL. The only part of the system that writes to the database.

```bash
npm run dev:backend   # from the project folder, http://localhost:3000
```

| Folder | What is in it |
| --- | --- |
| `src/auth` | Sign-in, sessions, and role checks |
| `src/sync` | What registers send and download |
| `src/modules` | One folder for each part, such as products, orders, and pricing |
| `src/entities` | The database tables |
| `src/migrations` | Database updates that run once at startup |
| `src/common` | Rules used by several modules, such as stock and costs |
| `test` | End-to-end tests |

See [Getting started](../../docs/getting-started.md) for the settings and tests, the [API reference](../../docs/api-reference.md), [Database](../../docs/database.md), and [Conventions](../../docs/conventions.md#backend).
