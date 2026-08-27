import { ShipmentStatus } from '../types/shipmentStatus';

export interface NormalizedParty {
  name: string;
  phone: string;
  email?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
}

export interface NormalizedPackage {
  weightKg: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  quantity: number;
  description: string;
  declaredValue: number;
  invoiceNumber: string;
  invoiceDate: string; // ISO 8601 date, e.g. "2026-08-27"
}

export type PaymentMode = 'COD' | 'PREPAID';

/**
 * Our internal, courier-agnostic shipment schema. Every adapter's mapper.ts
 * translates this into whatever shape its courier's API expects - callers of
 * the unified API never construct or see a courier-specific payload.
 */
export interface NormalizedShipmentInput {
  /** Our idempotency key. Sent to couriers that accept a caller-supplied order reference. */
  orderId: string;
  pickup: NormalizedParty;
  delivery: NormalizedParty;
  /** Address goods are returned to on RTO. Defaults to `pickup` when omitted. */
  returnTo?: NormalizedParty;
  package: NormalizedPackage;
  paymentMode: PaymentMode;
  /** Amount to collect on delivery. Required when paymentMode is 'COD'. */
  collectableValue?: number;
  /** Courier-agnostic hint, e.g. 'STANDARD' | 'EXPRESS' | 'SAME_DAY'. Adapters map to their own vocabulary and may ignore it. */
  serviceType?: string;
}

export interface CreateShipmentResult {
  courierOrderId: string;
  awbNumber: string;
  status: ShipmentStatus;
  /** Exact bytes exchanged with the courier, persisted for audit/debugging. */
  raw: { request: unknown; response: unknown };
}

export interface TrackingEventDTO {
  status: ShipmentStatus;
  description?: string;
  occurredAt: Date;
  raw: unknown;
}

export interface TrackShipmentResult {
  status: ShipmentStatus;
  /** Full travel history as reported by the courier, oldest first. */
  events: TrackingEventDTO[];
  raw: unknown;
}

export interface CancelShipmentResult {
  status: ShipmentStatus;
  raw: unknown;
}

export interface ShipmentRef {
  courierOrderId?: string;
  awbNumber?: string;
}

/**
 * The seam every courier partner plugs into. A new courier is a new class
 * implementing this interface plus one line in couriers/registry.ts - nothing
 * else in the app (controllers, services, DTOs) changes.
 */
export interface CourierAdapter {
  /** Machine-readable id, matches the `courier_partner` value consumers send (e.g. "urbanebolt"). */
  readonly name: string;

  createShipment(input: NormalizedShipmentInput): Promise<CreateShipmentResult>;
  trackShipment(ref: ShipmentRef): Promise<TrackShipmentResult>;
  cancelShipment(ref: ShipmentRef): Promise<CancelShipmentResult>;
}
