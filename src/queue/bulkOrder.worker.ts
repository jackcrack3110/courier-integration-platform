import { Job, Worker } from 'bullmq';
import { env } from '../config/env';
import * as batchRepo from '../db/repositories/batch.repository';
import { AppError } from '../lib/errors/AppError';
import { ErrorCode } from '../lib/errors/errorCodes';
import { logger } from '../lib/logger';
import { createOrder } from '../services/order.service';
import { BULK_ORDER_QUEUE_NAME, BulkOrderJobData } from './bulkOrder.queue';
import { createRedisConnection } from './connection';

/**
 * Processes one order from a bulk submission. A courier/business failure
 * (bad address, courier outage after retries, unsupported courier) is
 * expected traffic here, not an exception to propagate: it's caught and
 * recorded on the BatchItem so GET /orders/bulk/:id can report it, and the
 * job still completes successfully from BullMQ's point of view (see
 * queue/bulkOrder.queue.ts for why job-level retry is intentionally off).
 * Only a truly unexpected error - a bug, a lost DB connection - escapes this
 * function, which is exactly what should surface as a failed BullMQ job for
 * an operator to investigate.
 */
async function processJob(job: Job<BulkOrderJobData>): Promise<void> {
  const { batchId, batchItemId, orderId, courierPartner, input } = job.data;
  try {
    const { order } = await createOrder(courierPartner, input, logger);
    await batchRepo.markItemSucceeded(batchItemId, order.id);
  } catch (error) {
    const appError =
      error instanceof AppError
        ? error
        : new AppError(500, ErrorCode.INTERNAL_ERROR, error instanceof Error ? error.message : 'Unknown error');
    logger.error(
      { batchId, orderId, courierPartner, errorCode: appError.code, err: appError },
      'Bulk order item failed',
    );
    await batchRepo.markItemFailed(batchItemId, appError.code, appError.message);
  } finally {
    await batchRepo.completeBatchIfDone(batchId);
  }
}

export function startBulkOrderWorker(): Worker<BulkOrderJobData> {
  const worker = new Worker<BulkOrderJobData>(BULK_ORDER_QUEUE_NAME, processJob, {
    connection: createRedisConnection(),
    concurrency: env.BULK_ORDER_CONCURRENCY,
  });

  worker.on('failed', (job, error) => {
    logger.error(
      { jobId: job?.id, err: error },
      'Bulk order job failed at the infrastructure level (not a courier/business failure)',
    );
  });

  logger.info({ concurrency: env.BULK_ORDER_CONCURRENCY }, 'Bulk order worker started');
  return worker;
}

if (require.main === module) {
  startBulkOrderWorker();
}
