# Vimpact Care API

The backend for Vimpact Care. It serves the office web app and the guard app.

## What it does

- Sign-in and role-based access
- Gate passes with photos, and reading invoice details from a photo
- Uploads of business documents (Excel and CSV files) and search across them
- Label printing data
- Invoice reconciliation and reports
- User and role management

## Tech

Node.js, Express, SQL Server, AWS S3 for files, Google Cloud Vision for OCR.

## Run locally

Needs Node.js 22.22.1+, Bun and SQL Server.

```bash
bun install
cp .env.example .env   # fill in your own values
bun run dev
```

`sql/schema.sql` creates the tables in an empty database. Use a local or test
database for development, and never commit `.env`.

## Scripts

| Command            | Description            |
| ------------------ | ---------------------- |
| `bun run dev`      | Local dev server       |
| `bun test`         | Tests                  |
| `bun run lint`     | ESLint                 |
| `bun run fmt`      | Format with Prettier   |
| `bun run validate` | Lint, format and tests |

## Related

- `vimpactapp`: office web app
- `guard-pwa`: guard app
