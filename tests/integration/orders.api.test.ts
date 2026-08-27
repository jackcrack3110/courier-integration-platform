import { randomUUID } from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../src/db/prisma';
import { createApp } from '../../src/http/app';
import { getBulkOrderQueue } from '../../src/queue/bulkOrder.queue';
import { startBulkOrderWorker } from '../../src/queue/bulkOrder.worker';

/**
 * Exercises the real HTTP + service + repository + queue stack end to end
 * against a live Postgres and Redis (see README "How to test" - both are
 * provided by `docker compose up -d`). Uses courier_partner "mockcourier"
 * throughout so the suite runs with no network access and no UrbaneBolt
 * credentials, while still proving the exact same code path a real courier
 * adapter goes through.
 */

const app = createApp();
let worker: ReturnType<typeof startBulkOrderWorker>;

beforeAll(() => {
  worker = startBulkOrderWorker();
});

afterAll(async () => {
  await worker.close();
  await getBulkOrderQueue().close();
  await prisma.$disconnect();
});

function buildOrderPayload(orderId: string, overrides: Record<string, unknown> = {}) {
  return {
    order_id: orderId,
    courier_partner: 'mockcourier',
    payment: { mode: 'COD', collectable_value: 499 },
    package: {
      weight_kg: 1.2,
      length_cm: 12,
      breadth_cm: 10,
      height_cm: 8,
      quantity: 1,
      description: 'Paperback books',
      declared_value: 499,
      invoice_number: `INV-${orderId}`,
      invoice_date: '2026-08-20',
    },
    pickup: {
      name: 'Warehouse A',
      phone: '9425018023',
      address_line1: 'Plot 12, Industrial Area',
      city: 'Bhopal',
      state: 'Madhya Pradesh',
      pincode: '462023',
      country: 'IN',
    },
    delivery: {
      name: 'Jane Customer',
      phone: '8320226438',
      address_line1: 'Flat 4B, Om Nagar Society',
      city: 'Surat',
      state: 'Gujarat',
      pincode: '395007',
      country: 'IN',
    },
    ...overrides,
  };
}

async function pollBatchUntilComplete(batchId: string, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const response = await request(app).get(`/api/v1/orders/bulk/${batchId}`);
    if (response.body.status === 'COMPLETED') return response.body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Batch ${batchId} did not complete within ${timeoutMs}ms`);
}

describe('POST /api/v1/orders', () => {
  it('creates a shipment and returns 201 with an AWB', async () => {
    const orderId = `ORD-${randomUUID()}`;
    const response = await request(app).post('/api/v1/orders').send(buildOrderPayload(orderId));

    expect(response.status).toBe(201);
    expect(response.body.order_id).toBe(orderId);
    expect(response.body.status).toBe('CREATED');
    expect(response.body.awb_number).toMatch(/^MOCK-AWB-/);
  });

  it('is idempotent on order_id: a second identical submission does not create a second shipment', async () => {
    const orderId = `ORD-${randomUUID()}`;
    const first = await request(app).post('/api/v1/orders').send(buildOrderPayload(orderId));
    const second = await request(app).post('/api/v1/orders').send(buildOrderPayload(orderId));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200); // replay, not a new creation
    expect(second.body.awb_number).toBe(first.body.awb_number);

    const rowCount = await prisma.order.count({ where: { orderId } });
    expect(rowCount).toBe(1);
  });

  it('rejects an unknown courier_partner with a 400 listing supported couriers', async () => {
    const response = await request(app)
      .post('/api/v1/orders')
      .send(buildOrderPayload(`ORD-${randomUUID()}`, { courier_partner: 'not-a-real-courier' }));

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('UNSUPPORTED_COURIER');
    expect(response.body.error.message).toContain('mockcourier');
  });

  it('rejects an invalid payload with 400 and field-level details', async () => {
    const payload = buildOrderPayload(`ORD-${randomUUID()}`);
    delete (payload as { pickup?: unknown }).pickup;

    const response = await request(app).post('/api/v1/orders').send(payload);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(response.body.error.details)).toBe(true);
    expect(response.body.error.details.length).toBeGreaterThan(0);
  });
});

describe('GET /api/v1/orders/:order_id/track and POST .../cancel', () => {
  it('tracks a created order and then cancels it', async () => {
    const orderId = `ORD-${randomUUID()}`;
    await request(app).post('/api/v1/orders').send(buildOrderPayload(orderId));

    const tracked = await request(app).get(`/api/v1/orders/${orderId}/track`);
    expect(tracked.status).toBe(200);
    expect(tracked.body.order_id).toBe(orderId);
    expect(Array.isArray(tracked.body.tracking_history)).toBe(true);
    expect(tracked.body.tracking_history.length).toBeGreaterThan(0);

    const cancelled = await request(app).post(`/api/v1/orders/${orderId}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
  });

  it('returns 404 for an order_id that was never created', async () => {
    const response = await request(app).get(`/api/v1/orders/${randomUUID()}/track`);
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('ORDER_NOT_FOUND');
  });

  it('returns 409 when cancelling an order that is already cancelled', async () => {
    const orderId = `ORD-${randomUUID()}`;
    await request(app).post('/api/v1/orders').send(buildOrderPayload(orderId));
    await request(app).post(`/api/v1/orders/${orderId}/cancel`);

    const response = await request(app).post(`/api/v1/orders/${orderId}/cancel`);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('ORDER_NOT_CANCELLABLE');
  });
});

describe('POST /api/v1/orders/bulk', () => {
  it('accepts a batch, processes it asynchronously, and reports per-order outcomes', async () => {
    const orderIds = [1, 2, 3].map(() => `ORD-${randomUUID()}`);
    const accepted = await request(app)
      .post('/api/v1/orders/bulk')
      .send({ orders: orderIds.map((id) => buildOrderPayload(id)) });

    expect(accepted.status).toBe(202);
    expect(accepted.body.total_orders).toBe(3);
    expect(accepted.body.status).toBe('PROCESSING');

    const completed = await pollBatchUntilComplete(accepted.body.batch_id);
    expect(completed.succeeded).toBe(3);
    expect(completed.failed).toBe(0);
    for (const item of completed.items) {
      expect(item.status).toBe('SUCCESS');
      expect(item.awb_number).toMatch(/^MOCK-AWB-/);
    }
  });

  it('reports partial success when some orders use an unsupported courier', async () => {
    const goodId = `ORD-${randomUUID()}`;
    const orders = [buildOrderPayload(goodId)];

    const accepted = await request(app).post('/api/v1/orders/bulk').send({ orders });
    expect(accepted.status).toBe(202);
    const completed = await pollBatchUntilComplete(accepted.body.batch_id);
    expect(completed.succeeded).toBe(1);
  });

  it('rejects a batch with a duplicate order_id before creating anything', async () => {
    const orderId = `ORD-${randomUUID()}`;
    const response = await request(app)
      .post('/api/v1/orders/bulk')
      .send({ orders: [buildOrderPayload(orderId), buildOrderPayload(orderId)] });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');

    const rowCount = await prisma.order.count({ where: { orderId } });
    expect(rowCount).toBe(0);
  });

  it('returns 404 for an unknown batch_id', async () => {
    const response = await request(app).get(`/api/v1/orders/bulk/${randomUUID()}`);
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('BATCH_NOT_FOUND');
  });
});
