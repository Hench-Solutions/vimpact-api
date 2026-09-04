# Vimpact Care API (Node.js)

Node.js / Express port of [`vimpactcareapi`](../vimpactcareapi) (.NET 9) with the same routes, response envelope, JWT claims, PIN/password hashing, SQL, and OCR behavior.

The app is host-agnostic: configure storage and secrets via env vars and run it on any Node host. Frontends (`vimpactapp`, `guard-pwa`) can point `VITE_API_URL` at this service with no client changes.

## Requirements

- Node.js **20+**
- SQL Server (same database / schema as the .NET API)
- Optional: Google Cloud Vision API key (OCR)
- Optional: Azure Blob Storage (recommended wherever local disk is ephemeral or not shared)

## Quick start (local)

```bash
cd vimpact-api
cp .env.example .env
# Edit .env — set DB_CONNECT, JWT_SECRET, GOOGLE_VISION_API_KEY, etc.

npm install
npm run dev
```

API listens on `http://localhost:8000` by default (Swagger UI at `/`).

Set frontends:

```bash
VITE_API_URL=http://localhost:8000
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
| `GET` | `/gatepass/**` | Public | Photos (local disk or Azure Blob proxy) |
| `GET` | `/` | — | Swagger UI |
| `GET` | `/health` | — | Liveness |

Response envelope (camelCase):

```json
{
  "errorObj": [{ "errorCode": 0, "errorMessage": "Record found." }],
  "responseObj": { }
}
```

HTTP status mapping: `0→200`, `1→204`, `401→401`, `644→400`, other→`422`.

## Auth compatibility

- JWT: HS256, same issuer/audience/expiry env names as .NET `AppSettings`
- Claims use .NET `ClaimTypes.NameIdentifier` / `Name` URIs so tokens are interchangeable if `JWT_SECRET` matches
- PIN hash: `SHA256(`${mobile}:${pin}`)` → **uppercase** hex
- Password hash: `SHA256(`${username}:${password}`)` → uppercase hex

## Photo storage

| Provider | Env | Use when |
|----------|-----|----------|
| `local` (default) | `PHOTO_STORAGE_PATH=.data/gatepass` | Durable local disk; dirs created only on upload |
| `azure` | `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_CONTAINER` | Shared / cloud hosts without durable local disk |

DB stores relative paths like `/gatepass/{GatePassNo}/1.jpg`. Clients resolve them as `{API_BASE}/gatepass/...`. The API streams bytes from local disk or Azure Blob at that URL.

Set provider explicitly for each environment — there is no host auto-detection in app code.

### Azure Blob setup

1. Create a Storage account and a blob container (default name `gatepass`).
2. Copy **Access key → Connection string**.
3. Set:

```
PHOTO_STORAGE_PROVIDER=azure
AZURE_STORAGE_CONNECTION_STRING=DefaultEndpointsProtocol=https;AccountName=...;AccountKey=...;EndpointSuffix=core.windows.net
AZURE_STORAGE_CONTAINER=gatepass
```

Multipart uploads write to Blob; `GET /gatepass/**` streams the blob so existing frontends keep working.

## Deploy (example: Vercel)

`vercel.json` is optional deploy config (rewrites + `maxDuration`). App behavior is still driven only by env vars.

1. Set Root Directory to `vimpact-api` (or deploy this folder).
2. Configure env vars from `.env.example`. For serverless / ephemeral FS, use Azure:

```
PHOTO_STORAGE_PROVIDER=azure
AZURE_STORAGE_CONNECTION_STRING=...
AZURE_STORAGE_CONTAINER=gatepass
DB_CONNECT=...
JWT_SECRET=...
GOOGLE_VISION_API_KEY=...
```

3. Allow SQL Server connections from the host’s egress IPs.
4. Point `VITE_API_URL` at the deployed API URL.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Watch mode local server |
| `npm start` | Production local server |

## Project layout

```
vimpact-api/
  api/index.js              Serverless-style entry (thin Express export)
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
  .data/gatepass/           Local photo uploads (runtime; gitignored)
  vercel.json               Optional platform deploy config
  package.json
  .env.example
```
