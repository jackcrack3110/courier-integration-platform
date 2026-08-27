import { Order, Prisma, ShipmentStatus as PrismaShipmentStatus } from '@prisma/client';
import { prisma } from '../prisma';
import { ShipmentStatus } from '../../types/shipmentStatus';

const UNIQUE_CONSTRAINT_VIOLATION = 'P2002';

export interface CreatePendingInput {
  orderId: string;
  courierPartner: string;
  requestPayload?: Prisma.InputJsonValue;
}

export function findByOrderId(orderId: string): Promise<Order | null> {
  return prisma.order.findUnique({ where: { orderId } });
}

export function findById(id: string): Promise<Order | null> {
  return prisma.order.findUnique({ where: { id } });
}

export function create(data: CreatePendingInput): Promise<Order> {
  return prisma.order.create({
    data: {
      orderId: data.orderId,
      courierPartner: data.courierPartner,
      status: PrismaShipmentStatus.PENDING,
      requestPayload: data.requestPayload,
    },
  });
}

/**
 * Same as `create`, but swallows a unique-constraint violation on `orderId`
 * and returns null instead of throwing. This is the authoritative guard for
 * the bulk-create idempotency requirement: two concurrent workers racing to
 * create the same order_id can both pass an application-level "does it
 * exist?" check, but only one can win the database's unique index - the
 * loser gets null back and re-fetches the winner's row instead of creating a
 * duplicate shipment.
 */
export async function tryCreate(data: CreatePendingInput): Promise<Order | null> {
  try {
    return await create(data);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_CONSTRAINT_VIOLATION) {
      return null;
    }
    throw error;
  }
}

export interface MarkSucceededInput {
  courierOrderId: string;
  awbNumber: string;
  status: ShipmentStatus;
  requestPayload: Prisma.InputJsonValue;
  responsePayload: Prisma.InputJsonValue;
}

export function markSucceeded(id: string, data: MarkSucceededInput): Promise<Order> {
  return prisma.order.update({
    where: { id },
    data: {
      courierOrderId: data.courierOrderId,
      awbNumber: data.awbNumber,
      status: data.status as PrismaShipmentStatus,
      requestPayload: data.requestPayload,
      responsePayload: data.responsePayload,
      failureReason: null,
    },
  });
}

export interface MarkFailedInput {
  failureReason: string;
  requestPayload?: Prisma.InputJsonValue;
  responsePayload?: Prisma.InputJsonValue;
}

export function markFailed(id: string, data: MarkFailedInput): Promise<Order> {
  return prisma.order.update({
    where: { id },
    data: {
      status: PrismaShipmentStatus.FAILED,
      failureReason: data.failureReason,
      ...(data.requestPayload !== undefined ? { requestPayload: data.requestPayload } : {}),
      ...(data.responsePayload !== undefined ? { responsePayload: data.responsePayload } : {}),
    },
  });
}

export function updateStatus(
  id: string,
  status: ShipmentStatus,
  responsePayload?: Prisma.InputJsonValue,
): Promise<Order> {
  return prisma.order.update({
    where: { id },
    data: {
      status: status as PrismaShipmentStatus,
      ...(responsePayload !== undefined ? { responsePayload } : {}),
    },
  });
}
