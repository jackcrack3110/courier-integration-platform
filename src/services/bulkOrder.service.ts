import { Batch } from '@prisma/client';
import { CreateOrderDto, toNormalizedShipmentInput } from '../http/dto/createOrder.dto';
import * as batchRepo from '../db/repositories/batch.repository';
import { BatchItemWithOrder } from '../db/repositories/batch.repository';
import { BatchNotFoundError, ValidationError } from '../lib/errors/AppError';
import { enqueueBatch } from '../queue/bulkOrder.queue';
import { getSupportedCouriers, isSupportedCourier } from '../couriers/registry';

/**
 * Accepts up to MAX_BULK_ORDERS orders, persists a Batch + one PENDING
 * BatchItem per order synchronously (so GET /orders/bulk/:id is queryable
 * the instant this returns), then hands each order to the queue for
 * out-of-band processing and returns immediately. See DESIGN.md ("Bulk
 * Processing") for why this beats calling couriers sequentially inside the
 * request, and the trade-offs of the async-with-polling shape versus
 * streaming or holding the connection open.
 */
export async function submitBatch(orders: CreateOrderDto[]): Promise<Batch> {
  const duplicateOrderIds = findDuplicates(orders.map((order) => order.order_id));
  if (duplicateOrderIds.length > 0) {
    throw new ValidationError('orders contains duplicate order_id values within the same request', [
      { field: 'orders', message: `duplicate order_id values: ${duplicateOrderIds.join(', ')}` },
    ]);
  }

  const unsupported = orders.filter((order) => !isSupportedCourier(order.courier_partner));
  if (unsupported.length > 0) {
    const supported = getSupportedCouriers();
    throw new ValidationError('orders contains unsupported courier_partner values', [
      {
        field: 'orders',
        message: `unknown courier_partner for order_id(s) ${unsupported.map((o) => o.order_id).join(', ')}. Supported couriers: ${supported.join(', ')}`,
      },
    ]);
  }

  const batch = await batchRepo.createBatch(orders.map((order) => order.order_id));
  const itemsByOrderId = new Map(batch.items.map((item) => [item.orderId, item]));

  await enqueueBatch(
    orders.map((order) => {
      const item = itemsByOrderId.get(order.order_id);
      if (!item) throw new Error(`Invariant violated: no BatchItem created for order_id ${order.order_id}`);
      return {
        batchId: batch.id,
        batchItemId: item.id,
        orderId: order.order_id,
        courierPartner: order.courier_partner.toLowerCase(),
        input: toNormalizedShipmentInput(order),
      };
    }),
  );

  return batch;
}

export async function getBatch(batchId: string): Promise<Batch & { items: BatchItemWithOrder[] }> {
  const batch = await batchRepo.findBatchWithItems(batchId);
  if (!batch) throw new BatchNotFoundError(batchId);
  return batch;
}

function findDuplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates];
}
