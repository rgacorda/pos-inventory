# Features

What each app does. Who may do what is in [Architecture](architecture.md#roles).

## POS

| Page | What it is for |
| --- | --- |
| Point of Sale (`/`) | Scan or search products, take payment, print the receipt |
| Transactions (`/transactions`) | Today's sales on this register, by payment method and status |
| Scan Receipt (`/scan`) | Find a sale by the barcode on its receipt, to reprint or exchange it |
| Catalog Product (`/products`) | Look up products and prices |
| Select terminal (`/select-terminal`) | Choose which register this device is. Needed once |

- **Prices:** by piece, half pack, pack, or bundle (see [Bundles](#bundles)), with an optional add-on and a convenience fee.
- **Payments:** cash, card, digital wallet, or store credit.
- **Manual items:** sell something that is not in the catalog. These have no stock.
- **Customers:** find one by phone or name, register a new one, and earn or use loyalty points.
- **Exchange:** return items from a sale and use their value for new ones. Asks for the PIN.
- **Settings:** receipt paper of 58 mm or 80 mm, rounding up the amount due, a test print, and the PIN.

The four-digit PIN is asked before removing an item, clearing the order, adding a manual item, or starting an exchange. It is `0000` until you change it, and every register has its own.

**Keyboard**

| Where | Keys |
| --- | --- |
| Sales page | S opens the product search. ↑ ↓ choose cash, card, or e-wallet, and Enter opens it. Cash is chosen first |
| Product search | ↑ ↓ to choose, Enter to pick, Esc when there is nothing more to add |
| Adding a product | Arrows change the pieces, half packs, and packs. Space turns the add-on on or off, C the convenience fee. Enter adds it |
| Anywhere on the sales page | A barcode scanner works without clicking first |

## Inventory

### Overview

- **Dashboard:** today's sales and orders compared with yesterday.
- **Reports:** one date range for five tabs.
  - *Overview:* sales, profit, or orders per day, compared with the period before
  - *Products:* what each product earned, its margin, and what changed
  - *Stock:* what to reorder, how many days are left, and what stopped selling
  - *Financials:* profit and loss, expenses, purchases, and inventory value
  - *Hours & staff:* busy hours, cashiers, terminals, and payment methods

### Stock

- **Products:** add, edit, and archive. A product can also have unlimited stock, which is never counted, or be a temporary [promo product](#promo-products).
- **Price & Margin:** prices, margins, and markups of every product.
  - New prices can be saved one product at a time or all at once. All of them are saved, or none.
  - Admins can change many prices together, with a preview first.
  - Every change is in the price history, and an admin can restore an earlier price.
- **Variance Inventory:** staff count the shelves during a counting window. An admin compares the counts with the system and applies the corrections. Counts can also be imported from a PDF.
- **Deliveries:** stock is added when a delivery is marked as received. The top of the page compares this month and last month: what was received, and for admins also what the sold products cost.
  - **Pack sizes:** stock is counted with the pack size shown on the delivery form, which is also saved on the product. Changing it later does not change deliveries already entered: 5 packs of 8 stay 40 pieces.
  - **Pending deliveries:** if a product's size or prices changed after the delivery was saved, receiving it keeps the newer ones, unless they were edited on that delivery. The cost is still updated, and prices with a markup follow it.
- **Return Items:** goods sent back to a supplier. Stock is taken off when the return is recorded, and replacements are added when it is resolved.
- **Suppliers:** contact details, average purchases, and incentives.

#### Bundles

A product has one pack and one half-pack. Other sizes that the store puts together itself, such as by 6, by 8, or by 20, are added under **Bundles** on the product form. Each has its own price, and a product can have up to 10.

- **At the register** each size has its own button. The quantity is then charged at the lowest price the sizes allow, so a customer never pays more than another combination would cost. With a pack of 12 at ₱108, by 8 at ₱74, and ₱10 a piece, 20 pieces are one pack and one by 8: ₱182.
- **Products without bundles** are priced as before: packs first, then half-packs, then pieces.
- **When a delivery changes the cost,** a bundle with a markup gets a new price, and one without keeps its price. The delivery form shows both and lets you change them. Bundles are added and removed on the product only.
- **Price & Margin** covers bundles too, including bulk changes and the price history.

Stock is always counted in pieces. Receiving a delivery and counting stock use packs and half-packs, not bundles.

#### Promo products

For something sold only for a while, use the **Add Promo Product** button in Products. A product you already have becomes a promo, or a regular product again, with the **Promo product** tick box in its edit form. A promo is archived automatically when the first of these happens:

- **Its stock runs out.** The last pieces were sold, sent back to the supplier, or counted as gone. If a sale is then voided, the pieces are back and so is the product. A new promo product can wait at 0 for its first delivery, and it also stays while a saved count says there is more on the shelf.
- **Its last day is over.** The date is optional. The product is still sold on that day, and is archived within a minute after midnight. A register that is offline stops offering it at midnight too. With unlimited stock the date is required.

Products shows **Promo** next to the name, with the last day. Review → Archive shows **Promo sold out** or **Promo ended**, and the pieces left. An admin can restore it there. If its last day is over, that date is removed, and a new one can be set on the product.

Promo products are not listed in Duplicates, because they are often a second entry of a regular product.

### Sales

- **Orders:** every sale, with its details and a receipt reprint. Managers and admins can void or exchange a sale.
- **Manual Items:** what was sold without being in the catalog.
- **Customers:** loyalty members and their points. An admin can reset all points.
- **Expenses:** electricity, water, internet, wages, rent, and others, with a photo of the receipt.

**Voiding a sale** returns the stock, refunds the payment, and reverses the points. The sale stays in the list as Voided. A sale that was exchanged cannot be voided until its exchange is voided.

### Review

| Tab | Shows |
| --- | --- |
| Shortages | Sales that took more than the recorded stock |
| Problems | Products priced below cost, products sold without any markup, and sales that brought in less than their cost |
| Duplicates | Products that may have been entered twice |
| Edited | Products and deliveries that somebody changed. A product opens over the list, a delivery on its own page |
| Archive | Archived products, deliveries, and returns, to restore or delete. Promo products that are over are here too |

Managers only see Shortages.

**Sold without markup** (in Problems) lists the products whose selling price was the same as their cost when they were sold, for the chosen dates. Voided sales, manual items, and sales with no recorded cost are left out. Sales below cost have their own list.

**How duplicates are found**

| Reason | Matches | Example |
| --- | --- | --- |
| Same barcode | The same code, also when it was typed with spaces or dashes, or used as the SKU | |
| Same name | The same words and size, written another way | "Coke 1.5 Liter" and "Coke 1500ml" |
| Similar name | A typo, a short form, a missing size, or an extra word | "DM Ketchup 320g" and "Del Monte Ketchup 320g" |

Different sizes never match by name, and neither do names with one word swapped, such as another flavor. A pair marked as not duplicates is not listed again. Nothing is merged or deleted by itself. **Last delivery** shows when each product was last received and what one piece cost then, and marks the latest one in the group, to help choose which to keep. Edit and Archive open over the list, so you stay on this tab.

Editing a product never takes it off the list, even when it no longer looks like the others. Everything stays in its place while you work, also in a filter or a search. When the page is opened again, groups that no longer look alike are at the end, and **Kept after a change** shows only those. Only the **Not duplicates** button moves products to **Not duplicates**, where **Compare again** brings them back if they still look alike. Archiving one of two products takes both off the list, because only one is left. Three or more stay listed until there are two left.

Short brand names such as DM are listed in `SHORT_BRANDS` in [product-duplicates.ts](../apps/backend-api/src/modules/products/product-duplicates.ts).

### Administration

- **Users:** the people of this store and their roles. The subscription plan limits how many.
- **Organization:** the store's name, address, and subscription. The name is printed on receipts.
- **Terminals:** the registers, when each one last synced, and a button to ask one to sync now.

## Super Admin

- **Dashboard:** the number of stores and subscriptions.
- **Organizations:** create, edit, activate, or deactivate a store, and manage its subscription.
- **System Users:** sign out every session of every store.
- **System Reports:** not built yet.
