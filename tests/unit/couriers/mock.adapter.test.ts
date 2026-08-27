import { describe, expect, it } from 'vitest';
import { MockCourierAdapter } from '../../../src/couriers/mock/adapter';
import { CourierError } from '../../../src/lib/errors/AppError';
import { logger } from '../../../src/lib/logger';
import { ShipmentStatus } from '../../../src/types/shipmentStatus';
import { sampleShipmentInput } from '../fixtures';

function makeAdapter(failureRate = 0): MockCourierAdapter {
  return new MockCourierAdapter(
    { failureRate, timeoutMs: 1000, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 2 } },
    logger,
  );
}

describe('MockCourierAdapter', () => {
  it('implements the same CourierAdapter contract as every other courier', () => {
    const adapter = makeAdapter();
    expect(adapter.name).toBe('mockcourier');
    expect(typeof adapter.createShipment).toBe('function');
    expect(typeof adapter.trackShipment).toBe('function');
    expect(typeof adapter.cancelShipment).toBe('function');
  });

  it('creates a shipment and returns a fresh AWB with status CREATED', async () => {
    const adapter = makeAdapter();
    const result = await adapter.createShipment(sampleShipmentInput);
    expect(result.status).toBe(ShipmentStatus.CREATED);
    expect(result.awbNumber).toMatch(/^MOCK-AWB-/);
    expect(result.courierOrderId).toMatch(/^MOCK-ORD-/);
  });

  it('can track and then cancel a shipment it just created', async () => {
    const adapter = makeAdapter();
    const created = await adapter.createShipment(sampleShipmentInput);

    const tracked = await adapter.trackShipment({ awbNumber: created.awbNumber });
    expect(tracked.status).toBe(ShipmentStatus.CREATED);
    expect(tracked.events).toHaveLength(1);

    const cancelled = await adapter.cancelShipment({ awbNumber: created.awbNumber });
    expect(cancelled.status).toBe(ShipmentStatus.CANCELLED);

    const trackedAfterCancel = await adapter.trackShipment({ awbNumber: created.awbNumber });
    expect(trackedAfterCancel.status).toBe(ShipmentStatus.CANCELLED);
  });

  it('throws a CourierError when tracking an AWB it has no record of', async () => {
    const adapter = makeAdapter();
    await expect(adapter.trackShipment({ awbNumber: 'does-not-exist' })).rejects.toBeInstanceOf(CourierError);
  });

  it('fails createShipment after exhausting retries when failureRate is 1', async () => {
    const adapter = makeAdapter(1);
    await expect(adapter.createShipment(sampleShipmentInput)).rejects.toBeInstanceOf(CourierError);
  });
});
