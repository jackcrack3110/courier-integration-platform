# Design

## 1. Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  Consumer (OMS, web frontend)                                       │
└───────────────────────────────┬─────────────────────────────────────┘
                                 │  courier-agnostic JSON, courier_partner: "urbanebolt" | "mockcourier" | ...
┌───────────────────────────────▼─────────────────────────────────────┐
│  HTTP layer            src/http/{routes,controllers,middleware,dto}  │
│  - Zod validates + normalizes the request into our own DTO shape     │
│  - Controllers are thin: call a service, map the result to a DTO     │
└───────────────────────────────┬─────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────┐
│  Service layer                              src/services/*.service.ts│
│  - order.service: create/track/cancel one shipment, idempotency      │
│  - bulkOrder.service: batch bookkeeping + enqueue                    │
│  - Knows the CourierAdapter *interface* and the courier_partner       │
│    string. Never imports a concrete courier.                         │
└───────────────────────────────┬─────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────┐
│  Courier layer                                       src/couriers/*  │
│  registry.ts  → courier_partner string to CourierAdapter instance    │
│  types.ts     → the CourierAdapter interface + normalized DTOs       │
│  urbanebolt/  → adapter.ts, client.ts, mapper.ts, types.ts            │
│  mock/        → adapter.ts (bonus, no real backend)                  │
└───────────────────────────────┬─────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────┐
│  Persistence                                    src/db/repositories/*│
│  Order, TrackingEvent (append-only), Batch, BatchItem  (Prisma)      │
└────────────────────────────────────────────────────────────────────┘

  Bulk path branches off the service layer into a queue:
  bulkOrder.service → BullMQ queue → bulkOrder.worker → order.service.createOrder
  (the worker calls the *same* createOrder function the single-order endpoint
  uses - one code path, two entry points)
```

## 2. Pattern: Adapter (a.k.a. Strategy) for courier integrations

Every courier partner implements one interface, `CourierAdapter`
([src/couriers/types.ts](src/couriers/types.ts)):

```ts
interface CourierAdapter {
  readonly name: string;
  createShipment(input: NormalizedShipmentInput): Promise<CreateShipmentResult>;
  trackShipment(ref: ShipmentRef): Promise<TrackShipmentResult>;
  cancelShipment(ref: ShipmentRef): Promise<CancelShipmentResult>;
}
```

`couriers/registry.ts` is the only place that maps a `courier_partner` string
to a concrete adapter. Everything above the courier layer - controllers,
DTOs, `order.service.ts`, the bulk worker - depends only on the interface and
the string, never on a concrete class. That's what makes "add a courier
without touching controllers/DTOs/services" true rather than aspirational:
there is no code path from a controller to `UrbaneBoltAdapter` that isn't
mediated by the registry lookup.

**Why Adapter over alternatives:**

- A big `switch (courierPartner)` in the service layer was the obvious
  alternative, and is exactly the thing requirement 3.2 rules out - every new
  courier would touch shared business logic and risk regressing existing
  ones.
- Adapter keeps each courier's translation logic (`mapper.ts`) and transport
  concerns (`client.ts`: auth, retry, error normalization) colocated and
  independently testable, while the interface (`types.ts`) is the enforced
  contract new couriers must satisfy.
- Each adapter package is also free to differ internally - UrbaneBolt needs a
  token cache and re-auth flow; a courier with a static API key wouldn't -
  without that leaking into the interface.

Each adapter is also responsible for one more thing: translating that
courier's own status vocabulary into our fixed `ShipmentStatus` enum
(`urbanebolt/mapper.ts`'s `STATUS_MAP`). A courier's status strings never
reach the database or a consumer - only our normalized set does.

## 3. Database schema

- **`orders`** - one row per shipment, `orderId` unique (the idempotency
  key). Carries `courierPartner`, `courierOrderId`, `awbNumber`, `status`,
  and `requestPayload`/`responsePayload` (JSONB) for audit.
- **`tracking_events`** - append-only, FK to `orders`. A row per status
  transition we've observed, with the raw courier payload and `occurredAt`.
  Nothing ever updates or deletes a row here.
- **`batches`** / **`batch_items`** - one `Batch` per bulk submission, one
  `BatchItem` per order in it (`PENDING` → `SUCCESS`/`FAILED`). `BatchItem`
  is deliberately separate from `Order`: an item can fail before an `Order`
  row ever exists (bad `courier_partner`, validation), and `(batchId,
  orderId)` is unique so the same order can't appear twice *within one
  submission*, while still allowing the same `order_id` to legitimately
  reappear in a later batch (resolved by `Order.orderId`'s own uniqueness).

## 4. Idempotency

`Order.orderId` has a unique DB constraint, and that - not application logic
- is what actually prevents two shipments. There are two places a race can
happen, and each is closed at the database level rather than by
check-then-act alone:

- **Two requests for a brand-new `order_id`.** Both can pass the
  application's "does it exist?" lookup, but only one `INSERT` can win the
  unique index. `order.repository.tryCreate` catches the loser's
  unique-violation and returns `null` instead of throwing; the loser then
  re-fetches and returns the winner's row *without ever calling the
  courier*. Only the transaction that actually won the insert proceeds to
  `callCourierAndPersist` - there's no way for the courier to be called
  twice here.
- **Two requests retrying the same `FAILED` order_id.** This is a separate
  path (the row already exists, so `tryCreate` isn't involved) and needs its
  own guard: `order.repository.claimForRetry` does a conditional
  `UPDATE ... WHERE id = ? AND status = 'FAILED'`, a compare-and-swap at the
  database level. Postgres serializes concurrent updates to the same row, so
  exactly one caller's update reports `count === 1` and proceeds to call the
  courier; the other sees `count === 0` and backs off. This holds across
  multiple horizontally-scaled app instances too, since the guarantee lives
  in Postgres, not in any one process's memory.

A replay of an already-succeeded `order_id` returns the stored result
without calling the courier again (`awbNumber` is already set); a replay
while a create/retry is still in flight (`status === PENDING`) also returns
the current state rather than racing a second courier call.

## 5. Bulk processing (100 orders)

`POST /orders/bulk` writes the `Batch` + `BatchItem` rows synchronously
(so `GET /orders/bulk/:id` is queryable immediately), enqueues one BullMQ job
per order, and returns `202` with a `batch_id` in well under the time 100
sequential courier calls would take. A separate worker process
(`bulkOrder.worker.ts`, `BULK_ORDER_CONCURRENCY` jobs in parallel, default
10) drains the queue and calls the exact same `order.service.createOrder`
the single-order endpoint uses.

**Why async-with-polling over the alternatives:**

- *Do it all in the request handler, just with `Promise.all`* - fails the
  "stay responsive" requirement outright: 100 concurrent outbound HTTP calls
  on one request thread, one slow/timed-out courier call and the whole HTTP
  response hangs or times out, and a server restart mid-batch loses
  everything with no record of what succeeded.
- *Stream results (SSE/chunked response)* - keeps the connection open for
  the whole batch, which reintroduces the timeout/restart fragility above
  and is awkward for most HTTP clients and load balancers to consume
  reliably.
- *Queue + poll (chosen)* - the request only pays for validation and two
  fast DB writes; a worker crash or restart just leaves jobs in Redis to be
  picked up again; concurrency is controlled centrally
  (`BULK_ORDER_CONCURRENCY`) instead of per-request; and the `Batch`/
  `BatchItem` rows are a durable, queryable record of progress. The
  trade-off is that the caller must poll `GET /orders/bulk/:batch_id`
  instead of getting a single synchronous answer, and the system needs Redis
  as an extra moving part.

BullMQ job `attempts` is intentionally `1`: the courier HTTP call has
already retried transient failures inside the adapter (see below) by the
time it would reach the queue's own retry. A second, outer retry layer would
mean an order that's genuinely rejected gets retried `adapter attempts ×
queue attempts` times for no benefit, or - worse - a slow courier gets
hammered harder during an outage. A failed item is recorded as `FAILED` on
its `BatchItem` with the normalized error code/message and is left there for
reconciliation (see below), not silently retried in the background.

## 6. Retry, auth, and error normalization

- **Backoff** ([src/lib/retry.ts](src/lib/retry.ts)) is a generic
  exponential-backoff-with-jitter helper, parameterized by an
  `isRetryable(error)` predicate. UrbaneBolt's client uses it around each
  HTTP call: network errors and 5xx are retried (`COURIER_RETRY_MAX_ATTEMPTS`,
  default 3, fully configurable via env); a courier 4xx is not, since
  retrying a rejected payload verbatim just fails again.
- **Auth** - `UrbaneBoltClient` caches the bearer token and, on a 401,
  invalidates it, re-authenticates exactly once, and retries the one call
  that failed (see `authenticatedRequest` in
  [urbanebolt/client.ts](src/couriers/urbanebolt/client.ts)). This sits
  *inside* the backoff wrapper's single attempt, so an auth failure that
  persists after re-auth is reported once, not retried into a loop.
- **Normalization** - every failure, from any adapter, becomes a
  `CourierError` with one of a fixed set of `ErrorCode`s
  (`COURIER_REJECTED_REQUEST`, `COURIER_AUTH_FAILED`, `COURIER_UNAVAILABLE`,
  `COURIER_RESPONSE_INVALID`) before it leaves the courier layer. The HTTP
  error middleware ([errorHandler.ts](src/http/middleware/errorHandler.ts))
  renders every `AppError` subclass (validation, not-found, unsupported
  courier, courier failures) into one JSON shape:

  ```json
  { "error": { "code": "...", "message": "...", "details": [...], "request_id": "..." } }
  ```

  A courier's own error code or raw message is never returned to the caller
  - only our `message`, which we control.
- **Reconciliation** - a `FAILED` order (in `orders`) or `BatchItem` carries
  `failureReason`/`errorMessage` and, where available, the raw courier
  request/response for debugging. There's no separate "retry queue":
  resubmitting the same `order_id` (single or in a new bulk batch) *is* the
  reconciliation path, because `createOrder` already treats a `FAILED`,
  no-AWB order as safe to retry on the same row (Section 4). This was a
  deliberate simplification over a scheduled reconciliation job, which felt
  like speculative infrastructure for a system with no operator tooling yet
  to act on it.

## 7. Trade-offs and what I'd change at real scale

- **Adapter instances are in-process singletons** (`registry.ts`), which is
  fine for one API/worker process each but means UrbaneBolt's token cache
  doesn't survive a restart or share across horizontally-scaled instances.
  At real scale I'd move the token into Redis with a short TTL so every
  instance shares it and a restart doesn't force a re-auth storm.
- **Tracking is pull-based** (the caller hits `GET .../track`, which
  conditionally polls the courier). UrbaneBolt's UAT docs don't expose a
  webhook, so this was the only option available; if a webhook exists in
  production, I'd add an inbound endpoint that appends `tracking_events`
  directly and made pull-based tracking the fallback rather than the only
  path.
- **UrbaneBolt's response shapes are inferred**, not documented - the
  published UAT Postman collection has zero example responses for any
  endpoint (see the top of
  [urbanebolt/types.ts](src/couriers/urbanebolt/types.ts)). The mapper is
  written defensively (accepts a few plausible field-name variants, treats
  an unrecognized status as "still in transit" rather than crashing) and
  this is called out explicitly rather than presented as certain - it's the
  single biggest risk in this codebase and the first thing to correct
  against real UrbaneBolt responses.
- **The idempotency guard is per-row, not per-batch.** Both create-race and
  retry-race are closed at the database level (Section 4), so the courier is
  never called twice for the same `order_id` concurrently - even across
  multiple horizontally-scaled API/worker instances, since the guarantee
  lives in Postgres row locking, not in-process state. What's *not* covered:
  a caller retrying with a different courier_partner for the same order_id
  after it already succeeded with a different one - `createOrder` treats an
  already-succeeded order as settled and returns it as-is, silently ignoring
  the new courier_partner, rather than erroring on the mismatch. That's a
  narrow enough case (a client bug, not a concurrency issue) that I'd add an
  explicit conflict check before shipping this, but didn't prioritize over
  the concurrency correctness above.
