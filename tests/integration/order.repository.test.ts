import { randomUUID } from 'crypto';
import { afterAll, describe, expect, it } from 'vitest';
import * as orderRepo from '../../src/db/repositories/order.repository';
import { prisma } from '../../src/db/prisma';

/**
 * Proves the compare-and-swap property claimForRetry relies on: when two
 * callers race to retry the same FAILED order, exactly one must win. This is
 * what stops order.service.createOrder from calling a courier twice for a
 * concurrently-retried order_id (see DESIGN.md section 4). Uses the real
 * Postgres connection (not mocked) so the assertion is about actual row
 * locking behavior, not application-level bookkeeping.
 */
describe('order.repository.claimForRetry', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('lets exactly one of two concurrent callers claim a FAILED order for retry', async () => {
    const orderId = `ORD-${randomUUID()}`;
    const order = await orderRepo.create({ orderId, courierPartner: 'mockcourier' });
    await orderRepo.markFailed(order.id, { failureReason: 'simulated failure for this test' });

    const [first, second] = await Promise.all([
      orderRepo.claimForRetry(order.id),
      orderRepo.claimForRetry(order.id),
    ]);

    expect([first, second].filter(Boolean)).toHaveLength(1);

    const afterClaim = await orderRepo.findById(order.id);
    expect(afterClaim?.status).toBe('PENDING');
  });

  it('returns false for an order that is not currently FAILED', async () => {
    const orderId = `ORD-${randomUUID()}`;
    const order = await orderRepo.create({ orderId, courierPartner: 'mockcourier' });

    const claimed = await orderRepo.claimForRetry(order.id);

    expect(claimed).toBe(false);
  });
});
