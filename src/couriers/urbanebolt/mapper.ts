import { ShipmentStatus } from '../../types/shipmentStatus';
import {
  CancelShipmentResult,
  CreateShipmentResult,
  NormalizedShipmentInput,
  TrackShipmentResult,
  TrackingEventDTO,
} from '../types';
import {
  UrbaneBoltAddressType,
  UrbaneBoltCancelResponse,
  UrbaneBoltCancelResponseItem,
  UrbaneBoltManifestItem,
  UrbaneBoltManifestResponse,
  UrbaneBoltManifestResultItem,
  UrbaneBoltTrackingEvent,
  UrbaneBoltTrackingResponse,
} from './types';

/**
 * UrbaneBolt's documented status vocabulary isn't published (the UAT
 * collection ships no example responses), so this table is our best
 * inference from field/status naming conventions used elsewhere in their API
 * (e.g. the NDR "rtoLock" / "reAttempt" endpoints). Matching is
 * case/whitespace-insensitive. Anything unrecognized falls back to
 * IN_TRANSIT with a warning logged by the caller rather than throwing, so an
 * unexpected status string degrades gracefully instead of breaking tracking.
 */
const STATUS_MAP: Record<string, ShipmentStatus> = {
  manifested: ShipmentStatus.CREATED,
  booked: ShipmentStatus.CREATED,
  created: ShipmentStatus.CREATED,
  pickupscheduled: ShipmentStatus.CREATED,
  pickedup: ShipmentStatus.PICKED_UP,
  intransit: ShipmentStatus.IN_TRANSIT,
  reachedatdestination: ShipmentStatus.IN_TRANSIT,
  outfordelivery: ShipmentStatus.OUT_FOR_DELIVERY,
  delivered: ShipmentStatus.DELIVERED,
  cancelled: ShipmentStatus.CANCELLED,
  canceled: ShipmentStatus.CANCELLED,
  rto: ShipmentStatus.FAILED,
  rtoinitiated: ShipmentStatus.FAILED,
  rtodelivered: ShipmentStatus.FAILED,
  undelivered: ShipmentStatus.FAILED,
  ndr: ShipmentStatus.FAILED,
  lost: ShipmentStatus.FAILED,
};

export function normalizeUrbaneBoltStatus(
  raw: string | undefined | null,
  fallback: ShipmentStatus = ShipmentStatus.IN_TRANSIT,
): ShipmentStatus {
  if (!raw) return fallback;
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  return STATUS_MAP[key] ?? fallback;
}

/** Maps the unified `service_type` hint onto UrbaneBolt's own codes. Unrecognized/absent values default to next-day delivery. */
const SERVICE_TYPE_MAP: Record<string, string> = {
  STANDARD: 'NDD',
  EXPRESS: 'NDD',
  SAME_DAY: 'SDD',
};

function toUrbaneBoltServiceType(serviceType: string | undefined): string {
  if (!serviceType) return 'NDD';
  return SERVICE_TYPE_MAP[serviceType] ?? 'NDD';
}

function splitAddress(line1: string, line2: string | undefined): string {
  return line2 ? `${line1}, ${line2}` : line1;
}

function toAddressType(role: 'pickup' | 'delivery' | 'return'): UrbaneBoltAddressType {
  // UrbaneBolt's sample payloads use "Seller" for shipper/return-to and
  // "Home" for the consignee; we don't have enough signal to do better than
  // that fixed mapping today.
  return role === 'delivery' ? 'Home' : 'Seller';
}

export function toManifestItem(
  input: NormalizedShipmentInput,
  customerCode: string,
): UrbaneBoltManifestItem {
  const returnTo = input.returnTo ?? input.pickup;

  return {
    customerCode,
    orderNumber: input.orderId,
    declaredValue: input.package.declaredValue,
    itemDescription: input.package.description,
    collectableValue: input.paymentMode === 'COD' ? (input.collectableValue ?? 0) : 0,
    height: input.package.heightCm,
    length: input.package.lengthCm,
    pieces: input.package.quantity,
    weight: input.package.weightKg,
    breadth: input.package.breadthCm,
    serviceType: toUrbaneBoltServiceType(input.serviceType),
    payMode: input.paymentMode === 'COD' ? 'COD' : 'PPD',

    rtnCity: returnTo.city,
    rtnName: returnTo.name,
    rtnEmail: returnTo.email ?? '',
    rtnState: returnTo.state,
    rtnMobile: Number(returnTo.phone),
    rtnAddress: splitAddress(returnTo.addressLine1, returnTo.addressLine2),
    rtnAddressType: toAddressType('return'),
    rtnCountry: returnTo.country,
    rtnPincode: Number(returnTo.pincode),

    shprCity: input.pickup.city,
    shprName: input.pickup.name,
    shprEmail: input.pickup.email ?? '',
    shprState: input.pickup.state,
    shprMobile: Number(input.pickup.phone),
    shprAddress: splitAddress(input.pickup.addressLine1, input.pickup.addressLine2),
    shprAddressType: toAddressType('pickup'),
    shprCountry: input.pickup.country,
    shprPincode: Number(input.pickup.pincode),

    consCity: input.delivery.city,
    consName: input.delivery.name,
    consEmail: input.delivery.email ?? '',
    consState: input.delivery.state,
    consMobile: Number(input.delivery.phone),
    consAddress: splitAddress(input.delivery.addressLine1, input.delivery.addressLine2),
    consAddressType: toAddressType('delivery'),
    consCountry: input.delivery.country,
    consPincode: Number(input.delivery.pincode),

    invoiceNumber: input.package.invoiceNumber,
    invoiceDate: input.package.invoiceDate,
    invoiceValue: input.package.declaredValue,
    itemQuantity: input.package.quantity,
  };
}

function extractManifestItems(response: UrbaneBoltManifestResponse): UrbaneBoltManifestResultItem[] {
  if (Array.isArray(response)) return response;
  if (response && Array.isArray((response as { data?: unknown }).data)) {
    return (response as { data: UrbaneBoltManifestResultItem[] }).data;
  }
  return [];
}

export function fromManifestResponse(
  orderId: string,
  requestPayload: unknown,
  response: UrbaneBoltManifestResponse,
): CreateShipmentResult {
  const items = extractManifestItems(response);
  const match = items.find((item) => item.orderNumber === orderId) ?? items[0];

  const awbNumber = match?.awb ?? match?.waybill;
  const courierOrderId = match?.referenceId ?? match?.shipmentId ?? awbNumber;

  if (!match || match.success === false || !awbNumber || !courierOrderId) {
    const reason = match?.error ?? match?.message ?? 'UrbaneBolt did not return an AWB for this order';
    throw new ManifestParseError(reason, { request: requestPayload, response });
  }

  return {
    courierOrderId,
    awbNumber,
    status: normalizeUrbaneBoltStatus(match.status, ShipmentStatus.CREATED),
    raw: { request: requestPayload, response },
  };
}

/** Thrown when a 2xx manifest response doesn't contain a usable AWB - a courier-response-shape problem, not a network/auth one. */
export class ManifestParseError extends Error {
  readonly raw: { request: unknown; response: unknown };
  constructor(message: string, raw: { request: unknown; response: unknown }) {
    super(message);
    this.name = 'ManifestParseError';
    this.raw = raw;
  }
}

function toTrackingEvent(event: UrbaneBoltTrackingEvent): TrackingEventDTO {
  const timestamp = event.statusDateTime ?? event.updatedAt;
  return {
    status: normalizeUrbaneBoltStatus(event.status),
    description: event.remark ?? event.location,
    occurredAt: timestamp ? new Date(timestamp) : new Date(),
    raw: event,
  };
}

export function fromTrackingResponse(response: UrbaneBoltTrackingResponse): TrackShipmentResult {
  const rawEvents = response.scans ?? response.trackingHistory ?? response.history ?? [];
  const events = rawEvents.map(toTrackingEvent);
  const latestStatus = response.currentStatus ?? response.status;

  return {
    status: normalizeUrbaneBoltStatus(latestStatus, events.at(-1)?.status ?? ShipmentStatus.IN_TRANSIT),
    events,
    raw: response,
  };
}

function extractCancelItem(
  response: UrbaneBoltCancelResponse,
  awb: string,
): UrbaneBoltCancelResponseItem | undefined {
  if (Array.isArray(response)) return response.find((item) => item.awb === awb) ?? response[0];
  if ('data' in response) return response.data.find((item) => item.awb === awb) ?? response.data[0];
  return response;
}

export function fromCancelResponse(response: UrbaneBoltCancelResponse, awb: string): CancelShipmentResult {
  const item = extractCancelItem(response, awb);
  if (item?.success === false) {
    throw new ManifestParseError(item.message ?? 'UrbaneBolt rejected the cancellation', {
      request: { awbs: awb },
      response,
    });
  }
  return {
    status: ShipmentStatus.CANCELLED,
    raw: response,
  };
}
