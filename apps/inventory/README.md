# Inventory

Products, stock, prices, orders, and reports for one store. A Next.js app that needs internet.

```bash
npm run dev:inventory   # from the project folder, http://localhost:3002
```

| File or folder | What is in it |
| --- | --- |
| `src/app/(dashboard)` | One folder for each page |
| `src/components` | The parts of the pages, such as `pricing`, `reports`, and `review` |
| `src/components/app-sidebar.tsx` | The menu, and which role sees what |
| `src/lib/api-client.ts` | API calls |

See [Features](../../docs/features.md#inventory) for what each page does, and [Architecture](../../docs/architecture.md#roles) for the roles.
