# Vimpact Care API (Node.js)

Node.js / Express port of [`vimpactcareapi`](../vimpactcareapi) (.NET 9) with the same routes, response envelope, JWT claims, PIN/password hashing, SQL, and OCR behavior — ready for local use and Vercel.

Frontends (`vimpactapp`, `guard-pwa`) can point `VITE_API_URL` at this service with no client changes.

## Requirements

- Node.js **20+**
- SQL Server (same database / schema as the .NET API)
- Optional: Google Cloud Vision API key (OCR)
- Optional: Azure Blob Storage (recommended photo storage on Vercel)

## Quick start (local)

```bash
cd vimpact-api
cp .env.example .env
# Edit .env — set DB_CONNECT, JWT_SECRET, GOOGLE_VISION_API_KEY, etc.

npm install
npm run dev
```

API listens on `http://localhost:5035` by default (Swagger UI at `/`).

Set frontends:

```bash
VITE_API_URL=http://localhost:5035
```

## Endpoint map (.NET → Node)

| Method | Path | Auth | Notes |
|--------|------|------|--------|
| `POST` | `/v1/Auth` | Anonymous | Mode: `ValidateMobile` \| `SetPin` \| `VerifyPin` |
| `POST` | `/v1/User` | Anonymous | Mode: `Add` \| `Update` \| `Login` |
| `GET` | `/v1/User/list` | Anonymous | Active users |
| `POST` | `/v1/GatePass` | Bearer JWT | Multipart Mode: `Add` \| `Delete` \| `DeletePhoto` |
| `GET` | `/v1/GatePass/list` | Bearer JWT | Guard's own history |
| `GET` | `/v1/GatePass/all` | Anonymous | Office view (all guards) |
| `GET` | `/v1/GatePass/{id}/photos` | Anonymous | Photo URLs |
| `POST` | `/v1/GatePass/ocr` | Anonymous | Google Vision OCR |
| `POST` | `/v1/GatePass/invoice` | Anonymous | Manual invoice save |
| `GET` | `/gatepass/**` | Public | Static / stored photos |
| `GET` | `/` | — | Swagger UI |
| `GET` | `/health` | — | Liveness |

Response envelope (camelCase, same as ASP.NET System.Text.Json):

```json
{
  "errorObj": [{ "errorCode": 0, "errorMessage": "Record found." }],
  "responseObj": { }
}
```

HTTP status follows the .NET `ApiActionFilter`: `0→200`, `1→204`, `401→401`, `644→400`, other→`422`.

## Auth compatibility

- JWT: HS256, same issuer/audience/expiry env names as .NET `AppSettings`
- Claims use .NET `ClaimTypes.NameIdentifier` / `Name` URIs so tokens are interchangeable if `JWT_SECRET` matches
- PIN hash: `SHA256(`${mobile}:${pin}`)` → **uppercase** hex (matches `Convert.ToHexString`)
- Password hash: `SHA256(`${username}:${password}`)` → uppercase hex

## Photo storage

| Provider | Env | Use when |
|----------|-----|----------|
| `local` (default) | `PHOTO_STORAGE_PATH=wwwroot/gatepass` | Local/dev — same layout as .NET |
| `azure` | `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_CONTAINER` | **Vercel production** (persistent) |

DB still stores relative paths like `/gatepass/{GatePassNo}/1.jpg`. The API serves them at that URL from local disk or Azure Blob.

### Vercel caveat

Serverless filesystem is **ephemeral**. With `PHOTO_STORAGE_PROVIDER=local` on Vercel, uploads may disappear between invocations. Use **`azure`** for production photo storage.

SQL Server: ensure the host allows connections from Vercel egress (firewall / Azure SQL firewall rules). Cold starts + long OCR calls: function `maxDuration` is set to 60s in `vercel.json`.

## Vercel deploy

1. Push this folder (or monorepo root with Root Directory = `vimpact-api`) to GitHub.
2. Import in Vercel → Framework Preset: Other.
3. Set environment variables from `.env.example` (never commit secrets).
4. Prefer:

```
PHOTO_STORAGE_PROVIDER=azure
AZURE_STORAGE_CONNECTION_STRING=...
AZURE_STORAGE_CONTAINER=gatepass
DB_CONNECT=...
JWT_SECRET=...
GOOGLE_VISION_API_KEY=...
```

5. Deploy. Point `VITE_API_URL` at the Vercel URL.

`vercel.json` rewrites all traffic to `api/index.js` (Express app).

## Matched vs intentional gaps

**Matched**

- All controller endpoints, modes, multipart field names (`Photos`, `Mode`, …)
- Envelope + status codes frontends already unwrap
- SQL queries (MERGE counter, soft deletes, invoice/OCR updates)
- Google Vision `DOCUMENT_TEXT_DETECTION` + invoice field heuristics
- CORS allow-all (or configure `CORS_ORIGIN`)
- Swagger at `/`

**Intentional / documented differences**

- Photo backend can be Azure Blob on Vercel (local disk remains default for parity with .NET)
- No HTTPS redirect middleware (TLS terminated by Vercel / reverse proxy)
- Swagger UI is Express-hosted OpenAPI rather than Swashbuckle (same docs surface)

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Watch mode local server |
| `npm start` | Production local server |

## Project layout

```
vimpact-api/
  api/index.js              Vercel serverless entry (thin)
  src/
    app.js                  Express app
    server.js               Local listener (npm run dev / start)
    config/                 Env loading + OpenAPI spec
    middleware/             Auth + error handler
    routes/                 Auth, User, GatePass
    services/               Business + OCR + invoice parser
      storage/              local | azure photo adapters
    db/                     mssql pool + query helpers
    utils/                  constants, crypto, response envelope
  wwwroot/gatepass/         Local photo uploads (gitignored contents)
  vercel.json
  package.json
  .env.example
```
