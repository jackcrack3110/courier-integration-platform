import { Prisma, ShipmentStatus as PrismaShipmentStatus, TrackingEvent } from '@prisma/client';
import { prisma } from '../prisma';
import { ShipmentStatus } from '../../types/shipmentStatus';

export interface AppendEventInput {
  orderId: string; // internal Order.id (FK), not the caller-facing order_id
  status: ShipmentStatus;
  rawPayload: Prisma.InputJsonValue;
  occurredAt: Date;
}

/** Append-only by convention: no update/delete repository functions exist for this table. */
export function append(data: AppendEventInput): Promise<TrackingEvent> {
  return prisma.trackingEvent.create({
    data: {
      orderId: data.orderId,
      status: data.status as PrismaShipmentStatus,
      rawPayload: data.rawPayload,
      occurredAt: data.occurredAt,
    },
  });
}

export function listForOrder(orderId: string): Promise<TrackingEvent[]> {
  return prisma.trackingEvent.findMany({
    where: { orderId },
    orderBy: { occurredAt: 'asc' },
  });
}

export function findLatestForOrder(orderId: string): Promise<TrackingEvent | null> {
  return prisma.trackingEvent.findFirst({
    where: { orderId },
    orderBy: { occurredAt: 'desc' },
  });
}
