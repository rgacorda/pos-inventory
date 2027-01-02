# Database

PostgreSQL, through TypeORM. Each table is described by a file in [entities/](../apps/backend-api/src/entities).

## Tables

| Group | Tables |
| --- | --- |
| Stores and people | `organizations`, `subscriptions`, `users`, `terminals` |
| Products and prices | `products`, `price_changes`, `price_adjustments`, `product_duplicate_dismissals` |
| Sales | `orders`, `order_items`, `payments` |
| Customers | `customers`, `customer_point_transactions` |
| Stock | `inventory_deliveries`, `inventory_returns`, `inventory_variance_counts`, `inventory_shortages`, `inventory_transactions` |
| Suppliers and costs | `suppliers`, `supplier_incentives`, `expenses` |

Good to know:

- Almost every table has an `organizationId`. Every query has to filter by it.
- `order_items` keeps the name, SKU, price, and cost from the moment of the sale, and has no foreign key to `products`.
- The products in a delivery or a return are stored in the row itself, as JSON.
- `inventory_transactions` is not used by any code. Stock changes are found in the sales, deliveries, returns, counts, and shortages themselves.
- `products.stockQuantity` can never go below zero.
- A promo product is archived by the backend, in [promo.ts](../apps/backend-api/src/common/promo.ts) when its stock reaches 0 and in [promo-scheduler.service.ts](../apps/backend-api/src/modules/products/promo-scheduler.service.ts) when its last day has passed.

## What deleting does

Products, deliveries, and returns are **archived** first. An archived record is hidden and can be restored in Review → Archive. Only an archived one can be deleted for good. Everything here is for admins only.

| Record | Archive first | Deleting for good |
| --- | --- | --- |
| Product | yes | Old sales stay complete. Its waiting stock counts are deleted |
| Delivery | yes | If it was received, the stock it added is taken off again |
| Return | yes | The stock goes back to how it was before the return |
| Order | no | A sale cannot be deleted, only voided. An unfinished order can, unless it has payments |
| Payment | no | Not possible once completed or refunded |
| Expense | no | Deleted at once |
| Supplier | no | Its incentives are deleted. Products, deliveries, and returns stay, without a supplier |
| Terminal | no | Refused if it has orders or payments. Make it inactive instead |
| User | no | Their sales and records stay, with the cashier's name. Nobody can delete their own account |
| Organization | no | Super admin only. Refused while anything belongs to it, including its subscription. Deactivate it instead |

If the database refuses a deletion, the API answers with a sentence the user can understand instead of the database error.

## Changing the database

In **development**, tables follow the entity files by themselves (`NODE_ENV=development`).

In **production** they do not. Every change needs a migration in [migrations/](../apps/backend-api/src/migrations), which the backend runs once at startup, before it answers any request:

1. Change the entity.
2. Add a file `<timestamp>-<name>.ts`, with a timestamp later than the newest one.
3. Add its class to the list in [database.config.ts](../apps/backend-api/src/config/database.config.ts).
4. Make it safe to run again: `IF NOT EXISTS`, and return early when the table is missing.
5. Test it on a copy of a database made by the version that is live now, with `NODE_ENV=production`. Compare the number of products and sales, and their totals, before and after.

Never delete or rewrite store data in a migration without keeping the old values.

Migrations only change tables that exist. They do not build a new database, which is why a new server needs `TYPEORM_SYNCHRONIZE=true` [once](deployment/first-install.md#7-start-everything).

To see which ones a database already has:

```sql
SELECT name FROM migrations ORDER BY timestamp;
```

[migration-production-update.sql](../migration-production-update.sql) in the project folder is not one of these. It makes the same changes by hand, for a live store. Add every new migration to it as well. See [Updating](deployment/updating.md).
