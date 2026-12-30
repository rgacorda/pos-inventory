# Architecture

One backend and three web apps, in one repository.

```
POS (works offline) ──── sales ────▶ ┌─────────────┐
                    ◀── products ─── │ Backend API │ ───▶ PostgreSQL
Inventory ◀────────────────────────▶ │  (NestJS)   │
Super Admin ◀──────────────────────▶ └─────────────┘
```

| Folder | What it is |
| --- | --- |
| [apps/backend-api](../apps/backend-api) | API. NestJS, TypeORM, PostgreSQL |
| [apps/pos](../apps/pos) | Cash register. Next.js, installable, keeps its data in IndexedDB |
| [apps/inventory](../apps/inventory) | Products, stock, prices, and reports for one store. Next.js |
| [apps/super-admin](../apps/super-admin) | Creates stores and manages subscriptions. Next.js |
| [packages/shared-types](../packages/shared-types) | Request and response types, roles, and statuses |
| [packages/shared-utils](../packages/shared-utils) | Prices, margins, tax, and stock rules used by the backend and the apps |
| [packages/config](../packages/config) | Shared TypeScript and ESLint settings |

## Rules that must hold

- **PostgreSQL is the truth.** The apps never write to it directly, only through the API.
- **POS must work without internet.** A sale is saved on the register first and sent later.
- **A finished sale is never refused.** If there is not enough stock, the sale is kept, stock stops at zero, and the missing pieces are listed under Review → Shortages.
- **Stock belongs to the backend.** The quantity on a register is only a copy.
- **Sending twice is harmless.** Every sale has an id made on the register (`posLocalId`), so a repeated upload is recognized.
- **A sale keeps its own prices and costs.** Changing a product later does not change old sales or past profit.
- **Shared rules live in `shared-utils`,** and depend only on what they are given, so the register and the backend always agree.

Not planned: registers that talk to each other without the backend, a backend on each register, and checking stock across registers while offline.

## Stores

Each store is an *organization*. Products, orders, payments, users, terminals, and everything else belong to one, through `organizationId`. The backend takes the store from the signed-in user, never from what the browser asks for. SKUs, order numbers, and emails only have to be unique inside one store.

## Roles

| | Super Admin | Inventory | POS |
| --- | --- | --- | --- |
| **SUPER_ADMIN** | yes | no | no |
| **ADMIN** | no | everything | yes |
| **MANAGER** | no | daily work, without the pages below | yes |
| **CASHIER** | no | only counting stock | yes |

A manager can add and edit products, change prices, receive deliveries, record returns, and void sales. Only an admin can:

- open the Dashboard, Reports, Expenses, and Organization pages
- archive, restore, or delete records
- add or edit users and terminals
- apply stock counts, and make bulk price changes
- see duplicates, problems, edits, and the archive in Review

The backend checks the role on every request. Hiding a menu item in the app is only for convenience. The [API reference](api-reference.md) lists the role for each endpoint.

A few pages are hidden from managers while the API still answers them, such as reports and expenses. Do not rely on the menu to keep something secret from a manager.

## Sign-in

1. The user signs in with email and password. This needs internet.
2. The API returns a token that lasts 7 days (`JWT_EXPIRES_IN`). Open apps renew it, so a working day is never cut off.
3. Each request sends the token. The backend looks the user up every time, so a removed user, an inactive store, or an expired subscription stops working at once.
4. **Sign out every session** ends all tokens of a store, or of every store for a super admin.

A register that is already signed in keeps selling offline.

## Background work

- Every day at 2 AM, subscriptions past their end date become `EXPIRED`, and their users can no longer sign in.
- Database updates run once each when the backend starts. See [Database](database.md#changing-the-database).
