# Documentation

Start with the [project README](../README.md) for what the system is.

## Working on the code

| Document | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | Run everything on your computer, sign in for the first time, run the tests |
| [Architecture](architecture.md) | The apps, the rules they follow, stores, roles, and sign-in |
| [Features](features.md) | What each app does, page by page |
| [API reference](api-reference.md) | Every endpoint and who may call it |
| [Database](database.md) | Tables, what deleting does, and how to change the database |
| [Offline POS](offline.md) | What works without internet, how sales are sent, how to test it |
| [Conventions](conventions.md) | Messages to the user, error handling, and habits to keep |
| [Roadmap](roadmap.md) | What is not built yet |

## Running a live store

| Document | What it covers |
| --- | --- |
| [First install](deployment/first-install.md) | A new server, from an empty Ubuntu machine to HTTPS |
| [Updating, backup, and restore](deployment/updating.md) | **Read this before every update of a live store** |
| [Operations](deployment/operations.md) | Daily commands, troubleshooting, and the security checklist |
| [A second website](deployment/second-website.md) | Add another site to the same server without stopping the store |
| [Our server](deployment/our-server.md) | What is set up on the current machine |

## Old documents

[archive/](archive/README.md) holds documents from earlier in 2026 that the ones above replace. Do not follow them.

## Keeping this up to date

- Change the document in the same commit as the code it describes.
- Write each fact in one place, and link to it from the others.
- Never put a real password, email address, or key in a document.
