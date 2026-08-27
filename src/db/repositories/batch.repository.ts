import { Batch, BatchItem, BatchItemStatus, BatchStatus, Order } from '@prisma/client';
import { prisma } from '../prisma';

export type BatchItemWithOrder = BatchItem & { order: Order | null };

export function createBatch(orderIds: string[]): Promise<Batch & { items: BatchItem[] }> {
  return prisma.batch.create({
    data: {
      totalOrders: orderIds.length,
      status: BatchStatus.PROCESSING,
      items: {
        create: orderIds.map((orderId) => ({ orderId, status: BatchItemStatus.PENDING })),
      },
    },
    include: { items: true },
  });
}

export function findBatchWithItems(
  batchId: string,
): Promise<(Batch & { items: BatchItemWithOrder[] }) | null> {
  return prisma.batch.findUnique({
    where: { id: batchId },
    include: { items: { orderBy: { createdAt: 'asc' }, include: { order: true } } },
  });
}

export function markItemSucceeded(batchItemId: string, internalOrderId: string): Promise<BatchItem> {
  return prisma.batchItem.update({
    where: { id: batchItemId },
    data: { status: BatchItemStatus.SUCCESS, internalOrderId, errorCode: null, errorMessage: null },
  });
}

export function markItemFailed(batchItemId: string, errorCode: string, errorMessage: string): Promise<BatchItem> {
  return prisma.batchItem.update({
    where: { id: batchItemId },
    data: { status: BatchItemStatus.FAILED, errorCode, errorMessage },
  });
}

/** Flips the batch to COMPLETED once every item has resolved to SUCCESS or FAILED. Safe to call after every item completes; it's a no-op while items are still PENDING. */
export async function completeBatchIfDone(batchId: string): Promise<void> {
  const pendingCount = await prisma.batchItem.count({
    where: { batchId, status: BatchItemStatus.PENDING },
  });
  if (pendingCount === 0) {
    await prisma.batch.update({ where: { id: batchId }, data: { status: BatchStatus.COMPLETED } });
  }
}
