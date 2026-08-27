import { randomUUID } from 'crypto';
import { MockCourierConfig } from '../../config/couriers.config';
import { CourierError } from '../../lib/errors/AppError';
import { ErrorCode } from '../../lib/errors/errorCodes';
import { Logger } from '../../lib/logger';
import { retryWithBackoff } from '../../lib/retry';
import { ShipmentStatus } from '../../types/shipmentStatus';
import {
  CancelShipmentResult,
  CourierAdapter,
  CreateShipmentResult,
  NormalizedShipmentInput,
  ShipmentRef,
  TrackShipmentResult,
} from '../types';

const COURIER_NAME = 'mockcourier';

interface MockShipmentRecord {
  courierOrderId: string;
  awbNumber: string;
  createdAt: number;
  cancelled: boolean;
}

/**
 * A second, fully independent courier adapter with no real backend, proving
 * the plug-in contract: it implements the same `CourierAdapter` interface as
 * UrbaneBolt, is wired in purely through couriers/registry.ts, and required
 * zero changes to controllers, DTOs, or services. Useful for local
 * development and demos without live UrbaneBolt credentials.
 *
 * State lives in an in-memory Map, so it resets on restart and won't behave
 * consistently across multiple app instances - fine for a demo adapter, not
 * a pattern to copy for a real courier.
 */
export class MockCourierAdapter implements CourierAdapter {
  readonly name = COURIER_NAME;
  private readonly shipments = new Map<string, MockShipmentRecord>();

  constructor(
    private readonly config: MockCourierConfig,
    private readonly logger: Logger,
  ) {}

  async createShipment(input: NormalizedShipmentInput): Promise<CreateShipmentResult> {
    await this.callRemote('createShipment', () => this.maybeSimulateFailure('createShipment'));

    const awbNumber = `MOCK-AWB-${randomUUID().slice(0, 8).toUpperCase()}`;
    const courierOrderId = `MOCK-ORD-${randomUUID().slice(0, 8).toUpperCase()}`;
    this.shipments.set(awbNumber, { courierOrderId, awbNumber, createdAt: Date.now(), cancelled: false });

    return {
      courierOrderId,
      awbNumber,
      status: ShipmentStatus.CREATED,
      raw: { request: input, response: { courierOrderId, awbNumber, status: 'CREATED' } },
    };
  }

  async trackShipment(ref: ShipmentRef): Promise<TrackShipmentResult> {
    await this.callRemote('trackShipment', () => this.maybeSimulateFailure('trackShipment'));
    const record = this.findRecord(ref);
    const status = this.deriveStatus(record);
    const occurredAt = new Date();

    return {
      status,
      events: [{ status, occurredAt, raw: { simulated: true, ageMs: Date.now() - record.createdAt } }],
      raw: { awbNumber: record.awbNumber, status },
    };
  }

  async cancelShipment(ref: ShipmentRef): Promise<CancelShipmentResult> {
    await this.callRemote('cancelShipment', () => this.maybeSimulateFailure('cancelShipment'));
    const record = this.findRecord(ref);
    const currentStatus = this.deriveStatus(record);

    if (currentStatus === ShipmentStatus.DELIVERED) {
      throw new CourierError(
        422,
        ErrorCode.COURIER_REJECTED_REQUEST,
        'MockCourier cannot cancel a shipment that has already been delivered',
        COURIER_NAME,
      );
    }

    record.cancelled = true;
    return { status: ShipmentStatus.CANCELLED, raw: { awbNumber: record.awbNumber, status: 'CANCELLED' } };
  }

  private findRecord(ref: ShipmentRef): MockShipmentRecord {
    const key = ref.awbNumber ?? ref.courierOrderId;
    const record = key ? this.shipments.get(key) : undefined;
    if (!record) {
      throw new CourierError(
        404,
        ErrorCode.COURIER_REJECTED_REQUEST,
        `MockCourier has no shipment matching ${JSON.stringify(ref)}`,
        COURIER_NAME,
      );
    }
    return record;
  }

  /** Deterministic status progression by elapsed time, so tracking is demoable without a real backend. */
  private deriveStatus(record: MockShipmentRecord): ShipmentStatus {
    if (record.cancelled) return ShipmentStatus.CANCELLED;
    const ageMs = Date.now() - record.createdAt;
    if (ageMs < 5_000) return ShipmentStatus.CREATED;
    if (ageMs < 15_000) return ShipmentStatus.PICKED_UP;
    if (ageMs < 30_000) return ShipmentStatus.IN_TRANSIT;
    if (ageMs < 45_000) return ShipmentStatus.OUT_FOR_DELIVERY;
    return ShipmentStatus.DELIVERED;
  }

  /**
   * Stands in for "make the HTTP call": adds simulated network latency and,
   * per MOCKCOURIER_FAILURE_RATE, a simulated transient outage - retried with
   * the same exponential-backoff policy a real adapter's HTTP client would
   * use (see UrbaneBoltClient.authenticatedRequest), so this adapter
   * exercises the shared retry path rather than special-casing failure.
   */
  private async callRemote(operation: string, simulate: () => void): Promise<void> {
    await retryWithBackoff(
      async () => {
        const delayMs = 50 + Math.random() * 150;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        simulate();
      },
      {
        maxAttempts: this.config.retry.maxAttempts,
        baseDelayMs: this.config.retry.baseDelayMs,
        maxDelayMs: this.config.retry.maxDelayMs,
        isRetryable: (error) => error instanceof CourierError && error.code === ErrorCode.COURIER_UNAVAILABLE,
        onRetry: (_error, attempt, delayMs) => {
          this.logger.warn(
            { courierPartner: COURIER_NAME, operation, attempt, delayMs: Math.round(delayMs) },
            'Retrying MockCourier call after a simulated transient failure',
          );
        },
      },
    );
  }

  private maybeSimulateFailure(operation: string): void {
    if (Math.random() >= this.config.failureRate) return;
    this.logger.warn({ courierPartner: COURIER_NAME, operation }, 'MockCourier simulating a transient failure');
    throw new CourierError(
      503,
      ErrorCode.COURIER_UNAVAILABLE,
      'MockCourier simulated outage (configured via MOCKCOURIER_FAILURE_RATE)',
      COURIER_NAME,
    );
  }
}

export function createMockCourierAdapter(config: MockCourierConfig, logger: Logger): CourierAdapter {
  return new MockCourierAdapter(config, logger);
}
