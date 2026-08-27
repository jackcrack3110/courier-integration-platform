import { Order, Prisma, TrackingEvent } from '@prisma/client';
import { getCourierAdapter, getSupportedCouriers, isSupportedCourier } from '../couriers/registry';
import { NormalizedShipmentInput, ShipmentRef } from '../couriers/types';
import * as orderRepo from '../db/repositories/order.repository';
import * as trackingRepo from '../db/repositories/trackingEvent.repository';
import { CourierError, OrderNotCancellableError, OrderNotFoundError, UnsupportedCourierError } from '../lib/errors/AppError';
import { ErrorCode } from '../lib/errors/errorCodes';
import { Logger, logger as defaultLogger } from '../lib/logger';
import { CANCELLABLE_STATUSES, ShipmentStatus } from '../types/shipmentStatus';

export interface CreateOrderResult {
  order: Order;
  /** false when this call resolved to a pre-existing, already-settled order (idempotent replay) instead of calling the courier. */
  created: boolean;
}

/**
 * Creates a shipment with whichever courier the caller asked for. Shared by
 * the single-order controller and the bulk worker, so its behavior (throw on
 * courier failure) is identical either way - each caller decides separately
 * how to present that failure (an HTTP error vs. a batch item record).
 *
 * Idempotent on `input.orderId`: a second call with the same order_id never
 * triggers a second courier call once the first has succeeded, and races
 * between concurrent callers are resolved by Order.orderId's unique
 * constraint (see order.repository.tryCreate), not by this function's
 * check-then-act logic alone.
 */
export async function createOrder(
  courierPartner: string,
  input: NormalizedShipmentInput,
  log: Logger = defaultLogger,
): Promise<CreateOrderResult> {
  const partnerKey = courierPartner.toLowerCase();
  if (!isSupportedCourier(partnerKey)) {
    throw new UnsupportedCourierError(courierPartner, getSupportedCouriers());
  }

  const existing = await orderRepo.findByOrderId(input.orderId);
  if (existing) {
    const settled = existing.awbNumber !== null || existing.status === ShipmentStatus.PENDING;
    if (settled) return { order: existing, created: false };

    // status === FAILED and no AWB was ever issued: safe to retry, but two
    // concurrent retries of the same order_id must not both call the
    // courier. claimForRetry is a compare-and-swap (FAILED -> PENDING) at
    // the database level - only the caller that actually flips the row
    // proceeds; the loser treats it as already in flight, mirroring how
    // tryCreate's unique-constraint race is handled below for brand-new orders.
    const claimed = await orderRepo.claimForRetry(existing.id);
    if (!claimed) {
      const current = await orderRepo.findByOrderId(input.orderId);
      return { order: current ?? existing, created: false };
    }
    return callCourierAndPersist(existing, partnerKey, input, log);
  }

  const created = await orderRepo.tryCreate({
    orderId: input.orderId,
    courierPartner: partnerKey,
    requestPayload: input as unknown as Prisma.InputJsonValue,
  });

  if (created) {
    return callCourierAndPersist(created, partnerKey, input, log);
  }

  // Lost the create race to a concurrent call for the same order_id (unique constraint on Order.orderId fired).
  const winner = await orderRepo.findByOrderId(input.orderId);
  if (!winner) {
    throw new CourierError(500, ErrorCode.COURIER_UNAVAILABLE, 'Order disappeared immediately after a create race', partnerKey);
  }
  return { order: winner, created: false };
}

async function callCourierAndPersist(
  order: Order,
  partnerKey: string,
  input: NormalizedShipmentInput,
  log: Logger,
): Promise<CreateOrderResult> {
  const adapter = getCourierAdapter(partnerKey);
  try {
    const result = await adapter.createShipment(input);
    const updated = await orderRepo.markSucceeded(order.id, {
      courierOrderId: result.courierOrderId,
      awbNumber: result.awbNumber,
      status: result.status,
      requestPayload: result.raw.request as Prisma.InputJsonValue,
      responsePayload: result.raw.response as Prisma.InputJsonValue,
    });
    await trackingRepo.append({
      orderId: updated.id,
      status: result.status,
      rawPayload: result.raw.response as Prisma.InputJsonValue,
      occurredAt: new Date(),
    });
    return { order: updated, created: true };
  } catch (error) {
    const failure = toCourierError(error, partnerKey);
    log.error(
      { orderId: order.orderId, courierPartner: partnerKey, errorCode: failure.code, err: failure },
      'Courier createShipment failed',
    );
    await orderRepo.markFailed(order.id, {
      failureReason: failure.message,
      responsePayload: failure.raw?.response as Prisma.InputJsonValue | undefined,
    });
    throw failure;
  }
}

export interface TrackOrderResult {
  order: Order;
  events: TrackingEvent[];
}

/**
 * Returns the last known state immediately if the shipment is in a terminal
 * status or has no AWB yet (nothing upstream to poll); otherwise polls the
 * courier and appends any status transitions we haven't recorded yet.
 * A courier failure here degrades to "return what we already know" rather
 * than erroring the read, since a stale status is far more useful to a
 * caller than a 502 on every track request during a courier outage.
 */
export async function trackOrder(orderId: string, log: Logger = defaultLogger): Promise<TrackOrderResult> {
  const order = await orderRepo.findByOrderId(orderId);
  if (!order) throw new OrderNotFoundError(orderId);

  if (!order.awbNumber || isTerminalStatus(order.status as ShipmentStatus)) {
    return { order, events: await trackingRepo.listForOrder(order.id) };
  }

  const adapter = getCourierAdapter(order.courierPartner);
  const ref: ShipmentRef = { awbNumber: order.awbNumber, courierOrderId: order.courierOrderId ?? undefined };

  let result;
  try {
    result = await adapter.trackShipment(ref);
  } catch (error) {
    log.warn(
      { orderId, courierPartner: order.courierPartner, err: error },
      'Courier trackShipment failed; returning last known state',
    );
    return { order, events: await trackingRepo.listForOrder(order.id) };
  }

  const latest = await trackingRepo.findLatestForOrder(order.id);
  const history = result.events.length > 0 ? result.events : [{ status: result.status, occurredAt: new Date(), raw: result.raw, description: undefined }];

  let cursor = latest?.status ?? null;
  for (const event of history) {
    if (event.status === cursor) continue;
    await trackingRepo.append({
      orderId: order.id,
      status: event.status,
      rawPayload: event.raw as Prisma.InputJsonValue,
      occurredAt: event.occurredAt,
    });
    cursor = event.status;
  }

  const updatedOrder =
    order.status !== result.status
      ? await orderRepo.updateStatus(order.id, result.status, result.raw as Prisma.InputJsonValue)
      : order;

  return { order: updatedOrder, events: await trackingRepo.listForOrder(order.id) };
}

/**
 * Cancels an order. Orders that never reached the courier (still PENDING,
 * no AWB - e.g. a bulk item cancelled before its worker turn) are cancelled
 * locally with no courier call; everything else goes through the courier's
 * cancellation endpoint.
 */
export async function cancelOrder(orderId: string, log: Logger = defaultLogger): Promise<Order> {
  const order = await orderRepo.findByOrderId(orderId);
  if (!order) throw new OrderNotFoundError(orderId);

  if (!CANCELLABLE_STATUSES.has(order.status as ShipmentStatus)) {
    throw new OrderNotCancellableError(orderId, order.status);
  }

  if (!order.awbNumber) {
    const updated = await orderRepo.updateStatus(order.id, ShipmentStatus.CANCELLED);
    await trackingRepo.append({
      orderId: order.id,
      status: ShipmentStatus.CANCELLED,
      rawPayload: { reason: 'cancelled before it was ever submitted to a courier' },
      occurredAt: new Date(),
    });
    return updated;
  }

  const adapter = getCourierAdapter(order.courierPartner);
  try {
    const result = await adapter.cancelShipment({
      awbNumber: order.awbNumber,
      courierOrderId: order.courierOrderId ?? undefined,
    });
    const updated = await orderRepo.updateStatus(order.id, result.status, result.raw as Prisma.InputJsonValue);
    await trackingRepo.append({
      orderId: order.id,
      status: result.status,
      rawPayload: result.raw as Prisma.InputJsonValue,
      occurredAt: new Date(),
    });
    return updated;
  } catch (error) {
    const failure = toCourierError(error, order.courierPartner);
    log.error(
      { orderId, courierPartner: order.courierPartner, errorCode: failure.code, err: failure },
      'Courier cancelShipment failed',
    );
    throw failure;
  }
}

function isTerminalStatus(status: ShipmentStatus): boolean {
  return status === ShipmentStatus.DELIVERED || status === ShipmentStatus.CANCELLED || status === ShipmentStatus.FAILED;
}

function toCourierError(error: unknown, courierPartner: string): CourierError {
  if (error instanceof CourierError) return error;
  const message = error instanceof Error ? error.message : 'Unknown error calling courier';
  return new CourierError(502, ErrorCode.COURIER_UNAVAILABLE, message, courierPartner, error);
}
