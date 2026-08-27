/**
 * The canonical status vocabulary for the whole platform. Every courier
 * adapter's mapper.ts is responsible for translating that courier's own
 * status strings into one of these - nothing courier-specific should ever
 * reach a controller, a consumer, or the database.
 *
 * Mirrored (by value, not by import - Prisma schemas can't import TS) in the
 * `ShipmentStatus` enum in prisma/schema.prisma. Keep the two in sync.
 */
export const ShipmentStatus = {
  PENDING: 'PENDING',
  CREATED: 'CREATED',
  PICKED_UP: 'PICKED_UP',
  IN_TRANSIT: 'IN_TRANSIT',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
} as const;

export type ShipmentStatus = (typeof ShipmentStatus)[keyof typeof ShipmentStatus];

/**
 * Statuses from which an order can still be cancelled. Matches UrbaneBolt's
 * own rule ("cancel a shipment before pickup") and is deliberately
 * conservative for every other courier until proven otherwise - once a
 * shipment is picked up, cancellation becomes an RTO flow, not a cancel.
 */
export const CANCELLABLE_STATUSES: ReadonlySet<ShipmentStatus> = new Set([
  ShipmentStatus.PENDING,
  ShipmentStatus.CREATED,
]);
