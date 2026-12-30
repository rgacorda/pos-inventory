# Offline POS

The register keeps working without internet. Sales are saved on the device and sent when the connection is back.

## What works offline

| Works | Needs internet |
| --- | --- |
| Opening and refreshing pages that were loaded before | Signing in |
| Searching and scanning products | New products and changed prices |
| Selling, taking payment, printing receipts | Finding a sale made on another register |
| Today's sales on this register | Registering a new customer |

Sign in and open the register once while online. This saves the pages, products, and customers on the device.

## What is saved on the device

In IndexedDB, defined in [db.ts](../apps/pos/src/lib/db.ts):

- sales and payments, each marked `pending`, `syncing`, `synced`, or `error`
- copies of the products, customers, and store details
- the terminal, the PIN, and the receipt settings

Clearing the browser's data deletes all of this, **including sales that were not sent yet**. Check that nothing is waiting first.

## How syncing works

While the register is online and signed in:

| What | How often |
| --- | --- |
| Products, prices, stock, and customers are checked for changes | Every 5 seconds, and when the window is opened again |
| New sales and payments are sent | Every 60 seconds, 25 at a time |
| Sales that failed are sent again | Every 2 minutes |
| The register checks whether an admin asked it to sync | Every 30 seconds with unsent sales, otherwise every 5 minutes |

Syncing stops when the connection drops and starts by itself when it returns.

### What happens when things do not match

| Situation | Result |
| --- | --- |
| Stock ran out while the register was offline | The sale is kept, stock stops at zero, and the shortage is listed under Review |
| The price changed while the register was offline | The sale keeps the price the customer paid |
| The same sale is sent twice | The second one is answered with `DUPLICATE` and changes nothing |
| Another sale already has the order number | The server gives this one a new number |
| The register's clock is wrong | The server corrects the time of the sale |

## How pages are saved

[next.config.ts](../apps/pos/next.config.ts) sets up the service worker. Scripts, styles, images, and fonts come from the device first. Pages come from the internet first, and from the device after 2 seconds without an answer. Pages are kept for 24 hours after they were last loaded. A page that was never loaded shows [offline.html](../apps/pos/public/offline.html).

When a new version is deployed, the register shows **Update available!** Refreshing installs it.

## Testing it

Use a production build. The backend uses port 3000, so give the register its own:

```bash
npx turbo run build --filter=pos
cd apps/pos
npx next start --port 3001
```

1. Open http://localhost:3001, sign in, and choose a terminal. Wait for **Offline mode ready**.
2. In Chrome, open DevTools → Network and choose **Offline**.
3. Refresh. The page still loads, and a banner says the register is offline.
4. Make a sale. It is listed under Transactions.
5. Choose **No throttling** again. The banner disappears, and the sale is sent within a minute.
6. Check in Inventory → Orders that the sale is there once, and that the stock went down once.

## When something is wrong

| Problem | Try |
| --- | --- |
| A page does not open offline | Open it once while online. Private windows do not keep pages |
| Still the old version after an update | Close every tab of the register and open it again |
| Sales stay unsent | Check the connection and sign in again if asked. The menu shows how many are waiting, with a button to retry |

To see what the browser saved, open DevTools → Application → **Service Workers**, **Cache Storage**, or **IndexedDB**. If the pages themselves are broken, run this in the console. It does not touch sales:

```javascript
const workers = await navigator.serviceWorker.getRegistrations();
await Promise.all(workers.map((worker) => worker.unregister()));
await Promise.all((await caches.keys()).map((name) => caches.delete(name)));
location.reload();
```

Do not use **Clear site data** on a real register. It deletes unsent sales too.
