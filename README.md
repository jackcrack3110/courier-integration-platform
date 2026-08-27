# Multi-Courier Integration Platform

A courier-agnostic backend for creating, tracking, and cancelling shipments
across multiple courier partners through one unified API. UrbaneBolt is the
first live integration; a bonus `MockCourier` adapter (no credentials, no
network) proves the plug-in architecture actually works for a second
courier. See [DESIGN.md](DESIGN.md) for the architecture, patterns, schema,
and trade-offs.

## Contents

- [Tech stack](#tech-stack)
- [Setup](#setup)
- [Running it](#running-it)
- [Testing](#testing)
- [API reference](#api-reference)
- [Error responses](#error-responses)
- [Adding a new courier](#adding-a-new-courier)
- [Assumptions](#assumptions)

## Tech stack

- **Node.js 20+ / TypeScript**, Express, Zod for request validation
- **PostgreSQL** via Prisma (orders, append-only tracking history, batches)
- **Redis + BullMQ** for the async bulk-order pipeline
- **Vitest + Supertest** for unit and integration tests
- **Pino** structured logging

## Setup

### Prerequisites

- Node.js 20+
- Docker (for Postgres + Redis via `docker-compose.yml`) - **or**, if Docker
  isn't available, install them locally instead (this was in fact how the
  project was developed and tested in this environment):
  ```bash
  brew install postgresql@16 redis
  brew services start postgresql@16
  brew services start redis
  createuser -s courier && psql -d postgres -c "ALTER USER courier WITH PASSWORD 'courier';"
  createdb -O courier courier_platform
  createdb -O courier courier_platform_test
  ```

### Steps

```bash
npm install
cp .env.example .env      # fill in URBANEBOLT_USERNAME/PASSWORD/CUSTOMER_CODE if you have UAT credentials
docker compose up -d      # Postgres on 5432, Redis on 6379 (skip if you installed them locally above)
npm run prisma:migrate    # creates the schema
```

### Environment variables

All in `.env.example`. Nothing is hardcoded - base URLs, credentials,
timeouts, and retry policy are all read from env at startup
(`src/config/env.ts` validates them with Zod and fails fast with a readable
error if anything required is missing).

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | API server port | `3000` |
| `DATABASE_URL` | Postgres connection string | - |
| `REDIS_URL` | Redis connection string (BullMQ) | - |
| `BULK_ORDER_CONCURRENCY` | Max parallel courier calls in the bulk worker | `10` |
| `COURIER_HTTP_TIMEOUT_MS` | Per-request timeout for any courier call | `10000` |
| `COURIER_RETRY_MAX_ATTEMPTS` | Attempts (including the first) before giving up | `3` |
| `COURIER_RETRY_BASE_DELAY_MS` / `COURIER_RETRY_MAX_DELAY_MS` | Exponential backoff bounds | `300` / `5000` |
| `URBANEBOLT_BASE_URL` | UAT by default | `https://uat.urbanebolt.in/api/v1` |
| `URBANEBOLT_USERNAME` / `URBANEBOLT_PASSWORD` | UrbaneBolt UAT credentials | - |
| `URBANEBOLT_CUSTOMER_CODE` | Assigned by UrbaneBolt, sent on every Manifest call | - |
| `MOCKCOURIER_FAILURE_RATE` | 0..1, fraction of MockCourier calls that simulate an outage | `0` |

## Running it

Two processes: the API server, and the bulk-order worker (kept separate so a
bulk spike can't starve the request-handling event loop - see DESIGN.md).

```bash
npm run dev          # API server, http://localhost:3000
npm run worker:dev   # bulk-order queue worker, separate terminal
```

Production build: `npm run build && npm start` / `npm run start:worker`.

## Testing

```bash
npm run lint     # eslint
npm run build    # tsc --noEmit via the build, catches type errors
npm test          # unit + integration (needs Postgres + Redis up, see Setup)
```

- **Unit tests** (`tests/unit`) cover the retry/backoff helper and the
  UrbaneBolt request/response mapper and status normalization in isolation
  - no network, no DB.
- **Integration tests** (`tests/integration`) drive the real Express app
  with Supertest against a live Postgres + Redis, using
  `courier_partner: "mockcourier"` throughout so the suite needs no
  UrbaneBolt credentials or network access while still exercising the exact
  same HTTP → service → repository → queue → worker path a real courier
  goes through. They cover: creation, idempotent replay, tracking, cancel,
  validation errors, unsupported-courier errors, and the full bulk pipeline
  (partial success, duplicate `order_id` rejection, batch polling).

  Point them at a *separate* database so they don't run against your dev
  data:
  ```bash
  createdb -O courier courier_platform_test   # if running Postgres locally
  DATABASE_URL="postgresql://courier:courier@localhost:5432/courier_platform_test?schema=public" \
    npm run prisma:migrate:deploy
  npm test
  ```
  (`tests/setup.ts` already points `DATABASE_URL`/`REDIS_URL` at
  `courier_platform_test` / `localhost:6379` by default if you don't export
  them yourself.)

All 44 tests pass as of this commit, verified against real Postgres 16 and
Redis (not mocked) in the environment this was built in.

## API reference

Base path: `/api/v1`. Full request/response bodies are in the [Postman
collection](postman/courier-platform.postman_collection.json); curl
equivalents below.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/orders` | Create a shipment. Idempotent on `order_id`. |
| `GET` | `/orders/:order_id/track` | Current status + full tracking history. |
| `POST` | `/orders/:order_id/cancel` | Cancel a shipment (before pickup). |
| `POST` | `/orders/bulk` | Submit up to 100 orders; returns `202` + `batch_id` immediately. |
| `GET` | `/orders/bulk/:batch_id` | Poll batch progress and per-order outcomes. |
| `GET` | `/health` / `/health/ready` | Liveness / DB readiness. |

Every `orders` request body carries `courier_partner` (currently
`"urbanebolt"` or `"mockcourier"`); the rest of the payload is the platform's
own normalized schema (below), never a courier-specific one.

```bash
curl -X POST http://localhost:3000/api/v1/orders \
  -H 'Content-Type: application/json' \
  -d '{
    "order_id": "ORD-1001",
    "courier_partner": "mockcourier",
    "service_type": "STANDARD",
    "payment": { "mode": "COD", "collectable_value": 499 },
    "package": {
      "weight_kg": 1.2, "length_cm": 12, "breadth_cm": 10, "height_cm": 8,
      "quantity": 1, "description": "Paperback books", "declared_value": 499,
      "invoice_number": "INV-1001", "invoice_date": "2026-08-20"
    },
    "pickup": {
      "name": "Warehouse A", "phone": "9425018023",
      "address_line1": "Plot 12, Industrial Area",
      "city": "Bhopal", "state": "Madhya Pradesh", "pincode": "462023", "country": "IN"
    },
    "delivery": {
      "name": "Jane Customer", "phone": "8320226438",
      "address_line1": "Flat 4B, Om Nagar Society",
      "city": "Surat", "state": "Gujarat", "pincode": "395007", "country": "IN"
    }
  }'

curl http://localhost:3000/api/v1/orders/ORD-1001/track

curl -X POST http://localhost:3000/api/v1/orders/ORD-1001/cancel

curl -X POST http://localhost:3000/api/v1/orders/bulk \
  -H 'Content-Type: application/json' \
  -d '{ "orders": [ /* up to 100 objects shaped like the create-order body above */ ] }'

curl http://localhost:3000/api/v1/orders/bulk/<batch_id>
```

## Error responses

Every endpoint fails the same way:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request body failed validation",
    "details": [{ "field": "pickup.pincode", "message": "pincode must be 4-10 digits" }],
    "request_id": "..."
  }
}
```

| `code` | HTTP | When |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Bad request body (field-level `details`) |
| `UNSUPPORTED_COURIER` | 400 | Unknown `courier_partner` (message lists supported ones) |
| `ORDER_NOT_FOUND` / `BATCH_NOT_FOUND` | 404 | No such `order_id` / `batch_id` |
| `ORDER_NOT_CANCELLABLE` | 409 | Order isn't in a cancellable state |
| `COURIER_REJECTED_REQUEST` | 422 | Courier 4xx - bad address, invalid pincode, etc. |
| `COURIER_AUTH_FAILED` / `COURIER_UNAVAILABLE` / `COURIER_RESPONSE_INVALID` | 502 | Courier auth failed after retry, outage after retries exhausted, or an unparseable 2xx |
| `INTERNAL_ERROR` | 500 | Unexpected server error |

A courier's own error code or raw message never reaches the client - only
the normalized `message` above (see DESIGN.md §6).

## Adding a new courier

No controller, route, DTO, or service file changes. Concretely:

1. `src/couriers/<name>/adapter.ts` implementing `CourierAdapter`
   (`createShipment` / `trackShipment` / `cancelShipment` - see
   `couriers/types.ts` for the exact contract, and `couriers/mock/adapter.ts`
   for the smallest complete example).
2. If it talks HTTP: a `client.ts` for auth/transport and a `mapper.ts` for
   translating between our normalized types and its wire format, following
   `couriers/urbanebolt/*` as the template.
3. Add its config (base URL, credentials, timeouts) to
   `src/config/couriers.config.ts`, sourced from new env vars in
   `src/config/env.ts` / `.env.example`.
4. Register it - one line in `src/couriers/registry.ts`:
   ```ts
   const factories: Record<string, () => CourierAdapter> = {
     urbanebolt: () => createUrbaneBoltAdapter(courierConfig.urbanebolt, logger),
     mockcourier: () => createMockCourierAdapter(courierConfig.mockcourier, logger),
     newcourier: () => createNewCourierAdapter(courierConfig.newcourier, logger), // <- this line
   };
   ```

Callers can immediately use it by sending `"courier_partner": "newcourier"`.

## Assumptions

- **UrbaneBolt response shapes are inferred.** The published UAT API
  collection (`https://documenter.getpostman.com/view/19172174/2sAYHzFhxb`)
  documents every request in full but ships **zero example responses** for
  any endpoint. `couriers/urbanebolt/types.ts` and `mapper.ts` were written
  defensively against the most plausible response shapes (a few field-name
  variants, array vs. `{ data: [...] }` wrapping) rather than a confirmed
  contract - this is flagged again inline in the code and in DESIGN.md §7 as
  the single biggest risk to correct against real UrbaneBolt traffic.
- **Status vocabulary.** UrbaneBolt's status strings aren't documented
  either; `normalizeUrbaneBoltStatus`'s mapping table is inferred from
  naming conventions visible elsewhere in their API (e.g. the NDR
  `rtoLock`/`reAttempt` endpoints) and defaults unrecognized values to
  `IN_TRANSIT` rather than failing tracking outright.
- **Cancellation window.** Only `PENDING` (never sent to a courier yet) and
  `CREATED` (AWB issued, not yet picked up) orders are cancellable, matching
  UrbaneBolt's own documented rule ("cancel a shipment before pickup").
- **`service_type`** on the unified API (`STANDARD` / `EXPRESS` /
  `SAME_DAY`) is a courier-agnostic hint each adapter maps to its own
  vocabulary (UrbaneBolt: `NDD`/`SDD`); it's optional and defaults
  sensibly if omitted.
- Endpoints beyond the required four (getToken/auth, Manifest/create,
  Tracking, Cancellation) that UrbaneBolt's collection exposes - Pincode
  serviceability, Print Label, ePOD, NDR/RTO, PayMode change - were left out
  as out of scope per the assignment's "pick the relevant subset."
