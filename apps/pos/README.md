# POS

The cash register. A Next.js app that can be installed and keeps working without internet.

```bash
npm run dev:pos   # from the project folder, http://localhost:3001
```

| File or folder | What is in it |
| --- | --- |
| `src/app/(dashboard)` | The pages: selling, transactions, receipt scan, and catalog |
| `src/lib/db.ts` | What is saved on the device |
| `src/lib/api-client.ts` | API calls and syncing |
| `next.config.ts` | What the browser keeps for offline use |

See [Offline POS](../../docs/offline.md) for how syncing works and how to test it, and [Features](../../docs/features.md#pos) for the pages and keyboard shortcuts.
