import { Queue } from 'bullmq';
import { NormalizedShipmentInput } from '../couriers/types';
import { createRedisConnection } from './connection';

export const BULK_ORDER_QUEUE_NAME = 'bulk-order-create';

export interface BulkOrderJobData {
  batchId: string;
  batchItemId: string;
  orderId: string;
  courierPartner: string;
  input: NormalizedShipmentInput;
}

let queue: Queue<BulkOrderJobData> | null = null;

/** Lazily created singleton so importing this module doesn't open a Redis connection until it's actually needed (keeps unit tests that don't touch the queue fast and connection-free). */
export function getBulkOrderQueue(): Queue<BulkOrderJobData> {
  if (!queue) {
    queue = new Queue<BulkOrderJobData>(BULK_ORDER_QUEUE_NAME, {
      connection: createRedisConnection(),
      defaultJobOptions: {
        // A courier failure is a business outcome we record on the Order/BatchItem,
        // not a queue-infrastructure problem BullMQ should retry - see
        // queue/bulkOrder.worker.ts and DESIGN.md's Retry Strategy section.
        attempts: 1,
        removeOnComplete: { age: 24 * 60 * 60 },
        removeOnFail: { age: 7 * 24 * 60 * 60 },
      },
    });
  }
  return queue;
}

/**
 * Enqueues one job per order in the batch. BullMQ's own worker concurrency
 * (BULK_ORDER_CONCURRENCY, see queue/bulkOrder.worker.ts) is what actually
 * bounds how many run in parallel - queuing all of them here is cheap and
 * lets the worker pull at its own pace.
 */
export async function enqueueBatch(jobs: BulkOrderJobData[]): Promise<void> {
  const q = getBulkOrderQueue();
  await q.addBulk(
    jobs.map((data) => ({
      name: 'create-order',
      data,
      // batchItemId is already a server-generated UUID, unique per (batch, order_id) - reusing
      // it as the BullMQ job id gives duplicate-enqueue protection for free, and sidesteps
      // BullMQ's rejection of ':' in custom ids, which a caller-supplied order_id could contain.
      opts: { jobId: data.batchItemId },
    })),
  );
}
