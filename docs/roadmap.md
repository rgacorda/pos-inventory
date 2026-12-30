# Roadmap

What is not built yet. Collected from the older documents and checked against the code on 30 December 2026.

## Emails

The system sends no email. Until it does, passwords and reset codes are only written to the backend's log, where anybody who can read the log can see them.

| Email | Today | Where |
| --- | --- | --- |
| Welcome for a new store's admin, with a first password | Password is written to the log | [organizations.service.ts](../apps/backend-api/src/modules/organizations/organizations.service.ts) |
| Password reset link, valid for one hour | Reset code is written to the log | [auth.service.ts](../apps/backend-api/src/auth/auth.service.ts) |
| Welcome for a new manager or cashier | The admin tells them | [users.service.ts](../apps/backend-api/src/modules/users/users.service.ts) |
| Subscription about to end, or ended | Nothing | [subscription-scheduler.service.ts](../apps/backend-api/src/modules/organizations/subscription-scheduler.service.ts) |

To build it: choose a provider (such as Resend, SendGrid, or Amazon SES), add an email module to the backend, start with the first two emails, and remove the log lines. Limit how often a reset can be asked for, and set up SPF and DKIM for the domain.

## Smaller gaps

- **System Reports** in Super Admin is an empty page.
- **Settings** and **Get Help** in the Inventory and Super Admin menus lead nowhere.
- The API has no limit on how often it can be called, not even for signing in.
- The API accepts requests from any website (`enableCors()` without a list).

## Ideas

- Photos of products
- Moving stock between branches
- Shifts: clocking in and out, and counting the cash drawer
- Receipts by email or text message
- Emails when stock is low
- A reason when voiding a sale
- Other languages, and a dark theme
