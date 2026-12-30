# API reference

Taken from the controllers in [apps/backend-api/src](../apps/backend-api/src). For the exact fields, see the DTO files next to each controller, and [dtos.ts](../packages/shared-types/src/dtos.ts) for sign-in and register sync.

**Address:** `http://localhost:3000` on your computer.

## Signing in

```bash
curl -X POST http://localhost:3000/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"your-password"}'
```

The answer has an `accessToken`. Send it with every other request:

```
Authorization: Bearer <accessToken>
```

## Good to know

- **Who** lists the roles that may call an endpoint. *Anyone signed in* means any user of a store. A super admin can only use `/auth` and `/organizations`.
- Everybody only sees the data of their own store.
- Fields that an endpoint does not know are refused with `400`.
- Dates are sent as `YYYY-MM-DD` or as ISO times.
- A request can be up to 5 MB.

| Status | Meaning |
| --- | --- |
| `200`, `201`, `204` | Done |
| `400` | Something in the request is wrong, or the record cannot be changed this way |
| `401` | Not signed in, the session ended, or the subscription expired |
| `403` | This role or store may not do this |
| `404` | Not found in this store |
| `409` | Already exists, or somebody changed it first |

Errors look like this. `message` is a list when several fields are wrong:

```json
{ "statusCode": 400, "message": "Order is already voided", "error": "Bad Request" }
```


## Sign-in

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /auth/login` | Sign in with `email` and `password` | Anyone |
| `GET /auth/session` | Check the session and get a fresh token | Anyone signed in |
| `POST /auth/logout-all` | End every session of the store, or of all stores for a super admin | Super admin, Admin |
| `POST /auth/change-password` | Change your own password | Anyone signed in |
| `POST /auth/request-password-reset` | Create a reset code, valid for one hour. It is only written to the log | Anyone |
| `POST /auth/reset-password` | Set a new password with a reset code | Anyone |

## Register sync

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /pos/sync/catalog` | Products, or only what changed `since` a time, in pages | Anyone signed in |
| `GET /pos/sync/customers` | Customers, or only what changed | Anyone signed in |
| `POST /pos/sync` | Send sales and payments | Anyone signed in |

## Products

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /products` | Add a product | Admin, Manager |
| `GET /products` | List products. `archived=true` lists the archive | Anyone signed in |
| `GET /products/barcode/:barcode` | Find one by barcode | Anyone signed in |
| `GET /products/:id` | One product | Anyone signed in |
| `PUT /products/:id` | Edit | Admin, Manager |
| `POST /products/:id/dismiss-edits` | Mark its edits as reviewed | Admin |
| `POST /products/:id/restore` | Restore from the archive | Admin |
| `DELETE /products/:id/permanent` | Delete an archived one for good | Admin |
| `DELETE /products/:id` | Archive | Admin |
| `GET /product-duplicates` | Possible duplicates, and pairs marked as different | Admin |
| `POST /product-duplicates/different` | Mark products as not duplicates | Admin |
| `POST /product-duplicates/keep-together` | Keep products listed together after one was changed | Admin |
| `POST /product-duplicates/compare-again` | Forget that they are different | Admin |

## Prices

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /pricing/products` | Prices and margins of every product | Admin, Manager |
| `POST /pricing/prices` | Save new prices of many products, all or none | Admin, Manager |
| `POST /pricing/products/:id/prices` | Save new prices of one product | Admin, Manager |
| `PUT /pricing/products/:id/bulk-rule` | How a product takes part in bulk changes | Admin |
| `POST /pricing/adjustments` | Change many prices together | Admin |
| `GET /pricing/sales` | Units and sales for the margin figures | Admin, Manager |
| `GET /pricing/thresholds` | What counts as a low margin | Admin, Manager |
| `PUT /pricing/thresholds` | Change what counts as a low margin | Admin |
| `GET /pricing/history` | Price history | Admin, Manager |
| `POST /pricing/history/:id/restore` | Bring back an earlier price | Admin |

## Sales

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /orders` | Create an order. Registers use `/pos/sync` instead | Anyone signed in |
| `GET /orders` | List, with search, dates, and pages | Anyone signed in |
| `GET /orders/stats` | Totals | Anyone signed in |
| `GET /orders/dashboard-stats` | Figures for the dashboard | Anyone signed in |
| `GET /orders/manual-items` | Items sold without being in the catalog | Anyone signed in |
| `GET /orders/lookup` | Find a sale by its receipt number | Anyone signed in |
| `GET /orders/:id` | One order with its items and payments | Anyone signed in |
| `PUT /orders/:id` | Edit an unfinished order | Admin, Manager |
| `DELETE /orders/:id` | Delete an unfinished order | Admin |
| `POST /orders/:id/sync` | Mark as synced | Anyone signed in |
| `POST /orders/:id/void` | Void a sale and return its stock | Admin, Manager |
| `POST /orders/:id/exchange` | Record that items were exchanged | Anyone signed in |
| `POST /payments` | Record a payment | Anyone signed in |
| `GET /payments` | List payments | Anyone signed in |
| `GET /payments/stats` | Totals | Anyone signed in |
| `GET /payments/method-stats` | Totals by payment method | Anyone signed in |
| `GET /payments/:id` | One payment | Anyone signed in |
| `PUT /payments/:id` | Edit | Admin, Manager |
| `DELETE /payments/:id` | Delete one that is not completed | Admin |
| `POST /payments/:id/refund` | Refund | Admin, Manager |

## Customers

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /customers/loyalty-settings` | Loyalty settings | Admin, Manager |
| `PUT /customers/loyalty-settings` | Change the loyalty settings | Admin |
| `POST /customers/loyalty-settings/expire-now` | Expire old points now | Admin |
| `POST /customers/reset-all-points` | Set the points of every customer to zero | Admin |
| `GET /customers` | List customers | Admin, Manager, Cashier |
| `GET /customers/lookup` | Find one by phone | Admin, Manager, Cashier |
| `GET /customers/search` | Search by name | Admin, Manager, Cashier |
| `GET /customers/:id` | One customer | Admin, Manager, Cashier |
| `GET /customers/:id/transactions` | Their points, earned and used | Admin, Manager, Cashier |
| `POST /customers` | Register a customer | Admin, Manager, Cashier |
| `PUT /customers/:id` | Edit a customer | Admin, Manager |

## Stock

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /inventory-deliveries` | List deliveries | Admin, Manager |
| `GET /inventory-deliveries/stats` | Totals | Admin, Manager |
| `GET /inventory-deliveries/:id` | One delivery | Admin, Manager |
| `POST /inventory-deliveries` | Record a delivery | Admin, Manager |
| `PUT /inventory-deliveries/:id` | Edit, or mark as received | Admin, Manager |
| `POST /inventory-deliveries/:id/dismiss-edits` | Mark its edits as reviewed | Admin |
| `POST /inventory-deliveries/:id/restore` | Restore from the archive | Admin |
| `DELETE /inventory-deliveries/:id/permanent` | Delete an archived one for good | Admin |
| `DELETE /inventory-deliveries/:id` | Archive | Admin |
| `GET /inventory-returns` | List returns | Admin, Manager |
| `GET /inventory-returns/stats` | Totals | Admin, Manager |
| `GET /inventory-returns/:id` | One return | Admin, Manager |
| `POST /inventory-returns` | Record a return | Admin, Manager |
| `PUT /inventory-returns/:id` | Edit | Admin |
| `PUT /inventory-returns/:id/resolve` | Resolve, and add the replacements to stock | Admin, Manager |
| `PUT /inventory-returns/:id/unresolve` | Undo resolving | Admin, Manager |
| `POST /inventory-returns/:id/restore` | Restore from the archive | Admin |
| `DELETE /inventory-returns/:id/permanent` | Delete an archived one for good | Admin |
| `DELETE /inventory-returns/:id` | Archive | Admin |
| `GET /inventory-variances/window` | When counting is open | Admin, Manager, Cashier |
| `PUT /inventory-variances/window` | Open or close counting | Admin |
| `GET /inventory-variances/stock/:productId` | Current stock of one product | Admin, Manager, Cashier |
| `GET /inventory-variances` | The products and counts to work on | Admin, Manager, Cashier |
| `POST /inventory-variances` | Save counts | Admin, Manager, Cashier |
| `POST /inventory-variances/check` | Check what applying the counts would change | Admin |
| `POST /inventory-variances/apply` | Correct the stock with the counts | Admin |
| `POST /inventory-variances/summary-import/preview` | Read counts from a PDF without saving | Admin |
| `POST /inventory-variances/summary-import` | Import counts from a PDF | Admin |
| `DELETE /inventory-variances/:id` | Clear a waiting count | Admin, Manager, Cashier |
| `GET /inventory-shortages` | List shortages | Admin, Manager |
| `GET /inventory-shortages/pending-count` | How many are waiting | Admin, Manager |
| `POST /inventory-shortages/:id/acknowledge` | Mark as seen | Admin, Manager |
| `POST /inventory-shortages/:id/resolve` | Resolve | Admin, Manager |
| `POST /inventory-shortages/:id/dismiss` | Dismiss | Admin |
| `POST /inventory-shortages/:id/notes` | Add a note | Admin, Manager |

## Suppliers and expenses

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /suppliers` | List suppliers | Admin, Manager |
| `GET /suppliers/:id/purchase-averages` | What is bought on average | Admin, Manager |
| `GET /suppliers/:id/incentives` | List incentives | Admin, Manager |
| `POST /suppliers/:id/incentives` | Record an incentive | Admin, Manager |
| `GET /suppliers/:id` | One supplier | Admin, Manager |
| `POST /suppliers` | Add | Admin, Manager |
| `PUT /suppliers/:id` | Edit | Admin, Manager |
| `DELETE /suppliers/:id` | Delete | Admin |
| `GET /expenses` | List expenses | Admin, Manager |
| `GET /expenses/stats` | Totals | Admin, Manager |
| `GET /expenses/:id` | One expense | Admin, Manager |
| `POST /expenses` | Add | Admin, Manager |
| `PUT /expenses/:id` | Edit | Admin, Manager |
| `DELETE /expenses/:id` | Delete | Admin |
| `POST /upload/receipt` | Upload a receipt photo or PDF, up to 5 MB, as `file` | Anyone signed in |
| `GET /upload/receipts/:filename` | Read a receipt of your own store | Anyone signed in |

## Reports

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /financials/report` | Sales, costs, profit, and daily figures | Admin, Manager |
| `GET /financials/products` | What each product earned, and its stock | Admin, Manager |
| `GET /financials/activity` | Busy hours, cashiers, terminals, and payment methods | Admin, Manager |
| `GET /financials/problems` | Sales that brought in less than their cost, and products sold at their cost | Admin, Manager |

## Store administration

| Endpoint | What it does | Who |
| --- | --- | --- |
| `POST /users` | Add a user | Admin |
| `GET /users` | List users | Admin, Manager |
| `GET /users/:id` | One user | Admin, Manager |
| `PUT /users/:id` | Edit | Admin |
| `DELETE /users/:id` | Delete | Admin |
| `POST /terminals` | Register a terminal | Admin |
| `GET /terminals` | List terminals | Anyone signed in |
| `GET /terminals/:id` | One terminal | Anyone signed in |
| `PUT /terminals/:id` | Edit | Admin |
| `DELETE /terminals/:id` | Delete one without sales | Admin |
| `POST /terminals/:id/sync` | Ask a register to sync now | Anyone signed in |
| `GET /terminals/check-sync/:terminalId` | A register asks whether it should sync | Anyone signed in |
| `POST /terminals/clear-sync/:terminalId` | A register answers that it did | Anyone signed in |
| `POST /organizations` | Create a store and its first admin | Super admin |
| `GET /organizations` | List stores | Super admin |
| `GET /organizations/:id` | One store. An admin only sees their own | Super admin, Admin |
| `GET /organizations/:id/stats` | Its numbers | Super admin |
| `PUT /organizations/:id` | Edit. An admin can only edit their own | Super admin, Admin |
| `DELETE /organizations/:id` | Delete an empty store | Super admin |
| `POST /organizations/:id/activate` | Activate | Super admin |
| `POST /organizations/:id/deactivate` | Deactivate. Its users cannot sign in | Super admin |
| `PUT /organizations/:id/subscription` | Change the plan, status, or end date | Super admin |
| `POST /organizations/subscriptions/check-expired` | Look for ended subscriptions now | Super admin |

## Health check

| Endpoint | What it does | Who |
| --- | --- | --- |
| `GET /` | Answers `Hello World!`. Use it to check that the API is up | Anyone |

## Sending sales from a register

`POST /pos/sync` takes `terminalId`, `sentAt`, `orders`, and `payments`. A payment points to its sale with `orderPosLocalId`. The full shape is `SyncRequestDto` in [dtos.ts](../packages/shared-types/src/dtos.ts).

Every sale and payment gets its own result, so one bad entry does not stop the others:

| Result | Meaning |
| --- | --- |
| `SUCCESS` | Saved. `serverId` is its id on the server |
| `DUPLICATE` | It was already saved earlier. Nothing changed |
| `ERROR` | Not saved. `message` says why, and the register sends it again later |

How often registers sync is in [Offline POS](offline.md#how-syncing-works).
