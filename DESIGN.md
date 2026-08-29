# Design

## 1. Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  Consumer (OMS, web frontend)                                       │
└───────────────────────────────┬─────────────────────────────────────┘
                                 │  courier-agnostic JSON, courier_partner: "urbanebolt" | "mockcourier" | ...
┌───────────────────────────────▼─────────────────────────────────────┐
│  HTTP layer            src/http/{routes,controllers,middleware,dto}  │
│  Zod validates + normalizes the request; controllers are thin        │
└───────────────────────────────┬─────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────┐
│  Service layer                              src/services/*.service.ts│
│  order.service (create/track/cancel, idempotency), bulkOrder.service │
│  Knows the CourierAdapter *interface* + the courier_partner string   │
│  only - never imports a concrete courier.                            │
└───────────────────────────────┬─────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────┐
│  Courier layer                                       src/couriers/*  │
│  registry.ts (string → adapter), types.ts (the interface),           │
│  urbanebolt/ and mock/ (adapter.ts, client.ts, mapper.ts)             │
└───────────────────────────────┬─────────────────────────────────────┘
┌───────────────────────────────▼─────────────────────────────────────┐
│  Persistence                                    src/db/repositories/*│
│  Order, TrackingEvent (append-only), Batch, BatchItem  (Prisma)      │
└────────────────────────────────────────────────────────────────────┘

  Bulk path branches off the service layer into a queue:
  bulkOrder.service → BullMQ → bulkOrder.worker → order.service.createOrder
  (the worker calls the *same* createOrder the single-order endpoint uses)
```

## 2. Pattern: Adapter (wearing Strategy's hat)

Every courier implements one interface, `CourierAdapter`
([src/couriers/types.ts](src/couriers/types.ts)):

```ts
interface CourierAdapter {
  readonly name: string;
  createShipment(input: NormalizedShipmentInput): Promise<CreateShipmentResult>;
  trackShipment(ref: ShipmentRef): Promise<TrackShipmentResult>;
  cancelShipment(ref: ShipmentRef): Promise<CancelShipmentResult>;
}
```

`couriers/registry.ts` is the only file that maps a `courier_partner` string
to a concrete adapter (**Strategy**: interchangeable implementations chosen
at runtime by that key); each adapter's `mapper.ts` translates between our
normalized schema and that courier's wire format (**Adapter**, in the
classic sense). Everything above the courier layer depends only on the
interface and the string, never on a concrete class - proven, not just
argued, by `MockCourier` shipping as a second adapter with zero changes to
any controller, DTO, or service.

The alternative - a `switch (courierPartner)` in the service layer - is
exactly what requirement 3.2 rules out: every new courier would touch shared
business logic and risk regressing the existing ones. Each adapter is also
responsible for translating that courier's own status vocabulary into our
fixed `ShipmentStatus` enum; a courier's raw status string never reaches the
database or a consumer.

## 3. Database schema

- **`orders`** - one row per shipment, `orderId` unique (the idempotency
  key). Carries `courierPartner`, `courierOrderId`, `awbNumber`, `status`,
  and `requestPayload`/`responsePayload` (JSONB) for audit.
- **`tracking_events`** - append-only, FK to `orders`. One row per observed
  status transition, with the raw courier payload and `occurredAt`; nothing
  here is ever updated or deleted.
- **`batches`** / **`batch_items`** - one `Batch` per bulk submission, one
  `BatchItem` per order. Kept separate from `Order` because an item can fail
  before an `Order` row ever exists. `@@unique([batchId, orderId])`, not a
  global unique, so the same `order_id` can legitimately reappear in a later
  batch - it's `Order.orderId`'s own uniqueness that prevents a duplicate
  shipment, not this constraint.

## 4. Idempotency

`Order.orderId`'s unique DB constraint - not application logic - is what
actually prevents two shipments. Two distinct races, each closed at the
database level:

- **Two requests for a brand-new `order_id`:** both can pass the "does it
  exist?" lookup, but only one `INSERT` wins the unique index.
  `tryCreate()` catches the loser's violation and returns `null`; the loser
  re-fetches the winner's row *without ever calling the courier*.
- **Two requests retrying the same `FAILED` order_id:** a separate path (the
  row already exists), closed by `claimForRetry()` - a conditional
  `UPDATE ... WHERE status = 'FAILED'`. Postgres serializes the update, so
  exactly one caller's write reports `count === 1` and proceeds; the other
  backs off. Holds across horizontally-scaled instances, since the guarantee
  lives in Postgres, not process memory. Proven under real concurrency in
  `tests/integration/order.repository.test.ts` via `Promise.all`.

**Known gap:** a replay with a *different* `courier_partner` than the one
that already succeeded is silently ignored rather than rejected - a client-
bug case, not a concurrency one, and the next thing I'd fix.

## 5. Bulk processing (100 orders)

`POST /orders/bulk` writes `Batch`/`BatchItem` rows synchronously, enqueues
one BullMQ job per order, and returns `202` + `batch_id` immediately. A
separate worker (`BULK_ORDER_CONCURRENCY` parallel jobs, default 10) drains
the queue via the same `order.service.createOrder` the single-order endpoint
uses.

| Option | Why not |
|---|---|
| `Promise.all` in the handler | 100 concurrent calls on the request thread; one slow courier hangs the response; a restart mid-batch loses everything with no record. |
| Stream results (SSE) | Same timeout/restart fragility, and awkward for most clients/load balancers to consume. |
| **Queue + poll (chosen)** | Request only pays for validation + 2 DB writes; a worker crash just leaves jobs in Redis; concurrency is centrally controlled. Trade-off: caller polls `GET /orders/bulk/:batch_id` instead of one synchronous answer. |

BullMQ's own `attempts` is `1`, deliberately: the courier call has already
retried transient failures inside the adapter. A second outer retry layer
would multiply attempts for a genuinely-rejected order, or hammer a courier
harder mid-outage. A failed item is recorded as `FAILED` with a normalized
reason; resubmitting the `order_id` later *is* the reconciliation path
(safe, by Section 4).

## 6. Retry, auth, and error normalization

- **Backoff** ([lib/retry.ts](src/lib/retry.ts)) - generic exponential
  backoff with jitter, parameterized by `isRetryable(error)`. Network errors
  and 5xx are retried (`COURIER_RETRY_MAX_ATTEMPTS`, default 3, env-driven);
  a 4xx is not, since retrying a rejected payload verbatim just fails again.
- **Auth** - the UrbaneBolt client caches its bearer token and, on 401,
  invalidates it, re-authenticates once, and retries the one failed call -
  inside the backoff wrapper's current attempt, not as a new one, so it
  can't become a retry-of-retries loop.
- **Normalization** - every failure becomes an `AppError`/`CourierError`
  with a fixed `ErrorCode` before it can reach the HTTP boundary. One
  middleware renders all of them into:
  ```json
  { "error": { "code": "...", "message": "...", "details": [...], "request_id": "..." } }
  ```
  A courier's raw error never reaches the client - only a message this
  codebase controls. `CourierError` optionally carries the raw courier
  request/response it saw, which gets persisted onto the `Order` row even on
  failure, so a failed shipment is a debuggable record, not a dead end.

## 7. Trade-offs and what I'd change at real scale

- **Token cache is per-instance memory** - fine for one process, but doesn't
  survive a restart or share across horizontally-scaled instances. At scale,
  move it to Redis with a short TTL.
- **Tracking is pull-based** - UrbaneBolt's UAT docs expose no webhook. If
  one exists in production, push should be primary and polling the fallback.
- **UrbaneBolt's response shapes are inferred, not documented** - the
  published UAT collection has zero example responses for any endpoint. The
  mapper is written defensively and this is flagged everywhere it matters -
  the single biggest risk in this codebase, and the first thing to verify
  against real traffic.
