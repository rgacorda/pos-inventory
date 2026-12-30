# Conventions

## Messages to the user

Show every message with the helpers in `src/lib/toast-utils.ts`, which each app has. Do not import `toast` from `sonner` directly.

| Helper | For | Stays |
| --- | --- | --- |
| `showSuccessToast(message, options?)` | Something worked | 3 s |
| `showErrorToast(message, options?)` | A wrong or missing entry | 4 s |
| `showErrorFromException(error, message)` | A failed request. Adds the reason the API gave, and logs the error | 4 s |
| `showWarningToast(message, options?)` | Something to look at | 3.5 s |
| `showInfoToast(message, options?)` | News | 3 s |

`options` takes a `description` and a `duration`.

Use the ready-made texts, so the same thing is always said the same way:

```typescript
try {
  await apiClient.updateProduct(id, data);
  showSuccessToast(SUCCESS_MESSAGES.UPDATED("Product"));
} catch (error) {
  showErrorFromException(error, ERROR_MESSAGES.UPDATE_FAILED("product"));
}
```

- `SUCCESS_MESSAGES`: `CREATED`, `UPDATED`, `DELETED`, `SAVED`, `ADDED`, `REMOVED`, `SYNCED`, `EXPORTED`. The name starts with a capital: `"Product"`.
- `ERROR_MESSAGES`: `LOAD_FAILED`, `CREATE_FAILED`, `UPDATE_FAILED`, `DELETE_FAILED`, `SAVE_FAILED`, `SYNC_FAILED`, `EXPORT_FAILED`, with a small letter: `"product"`. Also `REQUIRED_FIELD` and `INVALID_VALUE`.

The copy in POS also has `COMPLETED` and `NOT_FOUND`.

## Backend

- **Store:** take `organizationId` from the signed-in user with `requireOrganizationId(user)`. Never trust one sent by the browser.
- **Roles:** every new endpoint needs `JwtAuthGuard`, `RolesGuard`, and `@Roles(...)`. Without `@Roles`, anybody who is signed in to a store may call it.
- **Input:** describe it with a DTO class. Fields that are not in the class are refused.
- **Stock and money:** change them in one transaction and lock the rows first. When locking several products, always do it in the order of their ids, or two requests can block each other.
- **Errors:** throw an exception with a sentence the user can act on. "Cannot delete a sale. Void it so the stock and payment are reversed." is better than "Invalid status".

## Everywhere

- Rules about prices, margins, tax, and stock belong in `packages/shared-utils`, so the register and the backend cannot disagree.
- Work on a branch named `feat/...`, `fix/...`, or `chore/...`, and merge it into `master`.
- Write commit messages that say what changes for the user.
- Run the [tests](getting-started.md#tests) before merging.
- Changing a table? Follow [Changing the database](database.md#changing-the-database).
