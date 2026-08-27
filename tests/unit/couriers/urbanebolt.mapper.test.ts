import { describe, expect, it } from 'vitest';
import {
  ManifestParseError,
  fromCancelResponse,
  fromManifestResponse,
  fromTrackingResponse,
  normalizeUrbaneBoltStatus,
  toManifestItem,
} from '../../../src/couriers/urbanebolt/mapper';
import { ShipmentStatus } from '../../../src/types/shipmentStatus';
import { sampleShipmentInput } from '../fixtures';

describe('toManifestItem', () => {
  it('maps the normalized input onto UrbaneBolt field names', () => {
    const item = toManifestItem(sampleShipmentInput, 'UEBCUS0008');
    expect(item.customerCode).toBe('UEBCUS0008');
    expect(item.orderNumber).toBe('ORD-1');
    expect(item.payMode).toBe('COD');
    expect(item.collectableValue).toBe(500);
    expect(item.serviceType).toBe('SDD');
    expect(item.consPincode).toBe(395007);
    expect(item.shprMobile).toBe(9425018023);
  });

  it('defaults collectableValue to 0 and payMode to PPD for prepaid orders', () => {
    const item = toManifestItem(
      { ...sampleShipmentInput, paymentMode: 'PREPAID', collectableValue: undefined },
      'UEBCUS0008',
    );
    expect(item.collectableValue).toBe(0);
    expect(item.payMode).toBe('PPD');
  });

  it('falls back to the pickup address when no returnTo is given', () => {
    const item = toManifestItem(sampleShipmentInput, 'UEBCUS0008');
    expect(item.rtnPincode).toBe(item.shprPincode);
    expect(item.rtnAddress).toBe(item.shprAddress);
  });

  it('uses an explicit returnTo address when provided', () => {
    const item = toManifestItem(
      {
        ...sampleShipmentInput,
        returnTo: { ...sampleShipmentInput.pickup, pincode: '111111', city: 'Return City' },
      },
      'UEBCUS0008',
    );
    expect(item.rtnPincode).toBe(111111);
    expect(item.rtnCity).toBe('Return City');
  });
});

describe('normalizeUrbaneBoltStatus', () => {
  it.each([
    ['Manifested', ShipmentStatus.CREATED],
    ['Picked Up', ShipmentStatus.PICKED_UP],
    ['In Transit', ShipmentStatus.IN_TRANSIT],
    ['Out For Delivery', ShipmentStatus.OUT_FOR_DELIVERY],
    ['Delivered', ShipmentStatus.DELIVERED],
    ['Cancelled', ShipmentStatus.CANCELLED],
    ['RTO Initiated', ShipmentStatus.FAILED],
  ])('maps "%s" to %s', (raw, expected) => {
    expect(normalizeUrbaneBoltStatus(raw)).toBe(expected);
  });

  it('is case and whitespace insensitive', () => {
    expect(normalizeUrbaneBoltStatus('  picked_up ')).toBe(ShipmentStatus.PICKED_UP);
    expect(normalizeUrbaneBoltStatus('OUTFORDELIVERY')).toBe(ShipmentStatus.OUT_FOR_DELIVERY);
  });

  it('falls back to the given default for an unrecognized status', () => {
    expect(normalizeUrbaneBoltStatus('SomeBrandNewStatus', ShipmentStatus.CREATED)).toBe(ShipmentStatus.CREATED);
  });

  it('falls back to IN_TRANSIT when no explicit fallback and no status is given', () => {
    expect(normalizeUrbaneBoltStatus(undefined)).toBe(ShipmentStatus.IN_TRANSIT);
  });
});

describe('fromManifestResponse', () => {
  it('extracts the AWB and courier order id from a plain array response', () => {
    const response = [
      { orderNumber: 'ORD-1', awb: '200000001170', referenceId: 'REF-1', status: 'Manifested', success: true },
    ];
    const result = fromManifestResponse('ORD-1', [], response);
    expect(result.awbNumber).toBe('200000001170');
    expect(result.courierOrderId).toBe('REF-1');
    expect(result.status).toBe(ShipmentStatus.CREATED);
  });

  it('extracts results nested under a data key', () => {
    const response = { data: [{ orderNumber: 'ORD-1', awb: '200000001170' }] };
    const result = fromManifestResponse('ORD-1', [], response);
    expect(result.awbNumber).toBe('200000001170');
    // No referenceId/shipmentId given: courierOrderId falls back to the AWB itself.
    expect(result.courierOrderId).toBe('200000001170');
  });

  it('defaults a missing status to CREATED rather than the tracking fallback of IN_TRANSIT', () => {
    const response = [{ orderNumber: 'ORD-1', awb: '200000001170' }];
    const result = fromManifestResponse('ORD-1', [], response);
    expect(result.status).toBe(ShipmentStatus.CREATED);
  });

  it('throws ManifestParseError when the courier reports failure', () => {
    const response = [{ orderNumber: 'ORD-1', success: false, error: 'Invalid pincode' }];
    expect(() => fromManifestResponse('ORD-1', [], response)).toThrow(ManifestParseError);
  });

  it('throws ManifestParseError when no AWB is present at all', () => {
    expect(() => fromManifestResponse('ORD-1', [], [])).toThrow(ManifestParseError);
  });
});

describe('fromTrackingResponse', () => {
  it('maps scans into normalized tracking events, oldest first', () => {
    const response = {
      currentStatus: 'In Transit',
      scans: [
        { status: 'Manifested', statusDateTime: '2026-08-20T10:00:00Z' },
        { status: 'In Transit', statusDateTime: '2026-08-21T10:00:00Z' },
      ],
    };
    const result = fromTrackingResponse(response);
    expect(result.status).toBe(ShipmentStatus.IN_TRANSIT);
    expect(result.events).toHaveLength(2);
    expect(result.events[0]?.status).toBe(ShipmentStatus.CREATED);
    expect(result.events[1]?.status).toBe(ShipmentStatus.IN_TRANSIT);
  });

  it('falls back to the last event status when currentStatus is absent', () => {
    const response = { scans: [{ status: 'Delivered', statusDateTime: '2026-08-22T10:00:00Z' }] };
    const result = fromTrackingResponse(response);
    expect(result.status).toBe(ShipmentStatus.DELIVERED);
  });
});

describe('fromCancelResponse', () => {
  it('returns CANCELLED on success', () => {
    const result = fromCancelResponse({ awb: '123', success: true }, '123');
    expect(result.status).toBe(ShipmentStatus.CANCELLED);
  });

  it('throws ManifestParseError when the courier reports the cancellation failed', () => {
    expect(() =>
      fromCancelResponse({ awb: '123', success: false, message: 'Already delivered' }, '123'),
    ).toThrow(ManifestParseError);
  });
});
