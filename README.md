# Vimpact Care API (Node.js)

Node.js / Express port of `vimpactcareapi` (.NET 9, not part of this repo) with the same routes, response envelope, JWT claims, PIN/password hashing, SQL, and OCR behavior.

Frontends (`vimpactapp`, `guard-pwa`) point `VITE_API_URL` at this service.

## Requirements

- Node.js **22.22.1+**
- SQL Server (same database / schema as the .NET API)
- Optional: Google Cloud Vision API key (OCR)
- Photo storage: **AWS S3** (lazy; four `AWS_*` env vars required only for upload/serve photos — listing works with `DB_CONNECT` + `JWT_SECRET`)

## Quick start (local)

```bash
cd vimpact-api
cp .env.example .env
# Edit .env — set DB_CONNECT, JWT_SECRET, GOOGLE_VISION_API_KEY, etc.

bun install
bun run dev
```

API listens on `http://localhost:8000` by default (Swagger UI at `/`).

Frontends:

```bash
VITE_API_URL=http://localhost:8000
```

## Endpoint map (.NET → Node)

| Method | Path                       | Auth       | Notes                                              |
| ------ | -------------------------- | ---------- | -------------------------------------------------- |
| `POST` | `/v1/Auth`                 | Anonymous  | Mode: `ValidateMobile` \| `SetPin` \| `VerifyPin`  |
| `POST` | `/v1/User`                 | Admin¹     | Mode: `Add` \| `Update` \| `Login`                 |
| `GET`  | `/v1/User/list`            | Admin      | Active users                                       |
| `POST` | `/v1/GatePass`             | Guard      | Multipart Mode: `Add` \| `Delete` \| `DeletePhoto` |
| `GET`  | `/v1/GatePass/list`        | Guard      | Guard's own history                                |
| `GET`  | `/v1/GatePass/all`         | Office     | Office view (all guards)                           |
| `GET`  | `/v1/GatePass/{id}/photos` | Office/own | Photo URLs                                         |
| `POST` | `/v1/GatePass/ocr`         | Office     | Google Vision OCR (fills blank fields only)        |
| `POST` | `/v1/GatePass/invoice`     | Office     | Manual invoice save                                |
| `GET`  | `/gatepass/**`             | Office     | Photos (streams from S3)                           |
| `GET`  | `/`                        | —          | Swagger UI                                         |
| `GET`  | `/health`                  | —          | Liveness                                           |

¹ `Mode: Login` is public and returns a token plus the user's role and pages. "Admin" in the table means the Users page, which only Admin has. "Office" means any role with the All Entries page; "own" means a guard's own gate pass. All protected routes need `Authorization: Bearer <token>`. Role and pages are read from the database on each request: a missing or invalid token gives 401, missing access 403.

## Roles and pages

`MstRole`, `MstPage` and `MapRolePage` hold who can use what. An Admin edits roles under **User Management → Roles & Pages**; `/v1/Role` and `/v1/Me` serve that screen and the sidebar. Only the `Admin` and `Guard` rules, and which page each API route belongs to, are in code.

These tables already exist in the project database; the repo has no schema or setup scripts. Without them nobody can log in to the office app.

- `MstRole`: `RoleKey` (the value in `MstUser.Role`, up to 20 characters), `DisplayName`, `AppType` (`office` or `guard`), `IsSystem`
- `MstPage`: `PageKey`, `SectionTitle`, `Title`, `Path`, `Description`, `SortOrder`, `IsComingSoon`, `IsAdminOnly`
- `MapRolePage`: `RoleKey`, `PageKey`

A new screen needs a row in `MstPage` (added with SQL) and an entry in the office app's `src/lib/screens.jsx`.

Creating users needs an Admin token, so on an empty database the first Admin has to be inserted with SQL (`PasswordHash` is the uppercase hex SHA-256 of `username:password`).

The checks are only as strong as `JWT_SECRET`: use a long random value, never the one in `.env.example`.

Response envelope (camelCase):

```json
{
  "errorObj": [{ "errorCode": 0, "errorMessage": "Record found." }],
  "responseObj": {}
}
```

HTTP status mapping: `0→200`, `1→204`, `401→401`, `403→403`, `644→400`, other→`422`.

## Auth compatibility

- JWT: HS256, same issuer/audience/expiry env names as .NET `AppSettings`
- Claims use .NET `ClaimTypes.NameIdentifier` / `Name` URIs (tokens interchangeable if `JWT_SECRET` matches)
- PIN hash: `SHA256(`${mobile}:${pin}`)` → **uppercase** hex
- Password hash: `SHA256(`${username}:${password}`)` → uppercase hex

### Vercel JWT env (must match local / .NET)

Set these on the `vimpact-api` Vercel project (then **Redeploy**). Do **not** invent a new secret if Guard devices already have tokens — copy the value from local `.env` / .NET `JwtSecret`:

| Name                 | Required | Example / default                                                                                  |
| -------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`         | **Yes**  | Same string as local `.env` (currently the .NET Dev placeholder if that is what you deployed with) |
| `JWT_ISSUER`         | No       | `VimpactCareApi`                                                                                   |
| `JWT_AUDIENCE`       | No       | `VimpactCareApi.Client`                                                                            |
| `JWT_EXPIRY_MINUTES` | No       | `720` (12 hours)                                                                                   |

Paste `JWT_SECRET` **without** surrounding quotes on Vercel. Changing `JWT_SECRET` invalidates every existing Guard session — guards must log in again with PIN.

## Photo storage

Photos are stored in **AWS S3**. The API boots without AWS so `GET /v1/GatePass/all` and auth work with only `DB_CONNECT` + `JWT_SECRET`. Set these when uploading or serving photo bytes:

```
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=ap-south-1
AWS_S3_BUCKET=your-bucket
```

DB stores relative paths like `/gatepass/{GatePassNo}/1.jpg` (unchanged Guard/office contract). Clients resolve them as `{API_BASE}/gatepass/...`. Uploads write S3 keys `gatepass/{No}/{file}`; `GET /gatepass/**` streams bytes from S3. The photos list API returning `"url": "/gatepass/..."` is expected — relative DB paths, not absolute S3 URLs.

### One-time sync (existing wwwroot → S3)

Upload local `wwwroot/gatepass` so object keys match DB paths:

```bash
# From the folder that contains the gatepass/ directory (e.g. wwwroot):
aws s3 sync ./gatepass "s3://$AWS_S3_BUCKET/gatepass" --region "$AWS_REGION"
```

Resulting keys: `gatepass/{GatePassNo}/1.jpg`, etc. No DB changes needed.

## Deploy (example: Vercel)

1. Set Root Directory to `vimpact-api`.
2. Set the four `AWS_*` vars for photo upload/serve (optional for list-only). No `PHOTO_STORAGE_PROVIDER` needed.
3. Allow SQL Server connections from the host’s egress IPs.
4. Point `VITE_API_URL` at the deployed API URL.
5. One-time: sync existing photos to S3 (above).

## Scripts

| Command             | Description             |
| ------------------- | ----------------------- |
| `bun run dev`       | Watch mode local server |
| `bun test`          | Access-control tests    |
| `bun start`         | Production local server |
| `bun run lint`      | ESLint                  |
| `bun run lint:fix`  | ESLint with autofix     |
| `bun run fmt`       | Format with Prettier    |
| `bun run fmt:check` | Check formatting        |
| `bun run validate`  | Lint and format check   |

A Husky pre-commit hook runs lint-staged, then the ggshield secret scan if ggshield is installed.

## Project layout

```
vimpact-api/
  api/index.js              Serverless-style entry
  src/
    app.js                  Express app
    server.js               Local listener
    config/                 Env + OpenAPI
    middleware/             Auth + errors
    routes/                 Auth, User, GatePass
    services/               Business + OCR + storage (S3)
    db/                     mssql pool
    utils/                  constants, crypto, envelope
  vercel.json               Optional deploy config
  .env.example
```
