import { UrbaneBoltConfig } from '../../config/couriers.config';
import { CourierError, ValidationError } from '../../lib/errors/AppError';
import { ErrorCode } from '../../lib/errors/errorCodes';
import { Logger } from '../../lib/logger';
import { CancelShipmentResult, CourierAdapter, CreateShipmentResult, NormalizedShipmentInput, ShipmentRef, TrackShipmentResult } from '../types';
import { UrbaneBoltClient } from './client';
import { ManifestParseError, fromCancelResponse, fromManifestResponse, fromTrackingResponse, toManifestItem } from './mapper';

const COURIER_NAME = 'urbanebolt';

export class UrbaneBoltAdapter implements CourierAdapter {
  readonly name = COURIER_NAME;

  constructor(
    private readonly client: UrbaneBoltClient,
    private readonly customerCode: string,
    private readonly logger: Logger,
  ) {}

  async createShipment(input: NormalizedShipmentInput): Promise<CreateShipmentResult> {
    const manifestItem = toManifestItem(input, this.customerCode);
    const requestPayload = [manifestItem];
    const response = await this.client.createManifest(requestPayload);

    try {
      return fromManifestResponse(input.orderId, requestPayload, response);
    } catch (error) {
      throw this.wrapParseError(error, 'create shipment');
    }
  }

  async trackShipment(ref: ShipmentRef): Promise<TrackShipmentResult> {
    const awb = this.requireAwb(ref, 'track');
    const response = await this.client.track(awb);
    return fromTrackingResponse(response);
  }

  async cancelShipment(ref: ShipmentRef): Promise<CancelShipmentResult> {
    const awb = this.requireAwb(ref, 'cancel');
    const response = await this.client.cancel(awb);
    try {
      return fromCancelResponse(response, awb);
    } catch (error) {
      throw this.wrapParseError(error, 'cancel shipment');
    }
  }

  /** UrbaneBolt's tracking/cancellation endpoints are AWB-keyed; courierOrderId is only useful for create. */
  private requireAwb(ref: ShipmentRef, operation: string): string {
    const awb = ref.awbNumber ?? ref.courierOrderId;
    if (!awb) {
      throw new ValidationError(`Cannot ${operation} with UrbaneBolt: no AWB number is on file for this order.`);
    }
    return awb;
  }

  private wrapParseError(error: unknown, operation: string): CourierError {
    if (error instanceof ManifestParseError) {
      this.logger.error({ courierPartner: COURIER_NAME, raw: error.raw }, `UrbaneBolt ${operation} response could not be parsed`);
      return new CourierError(
        502,
        ErrorCode.COURIER_RESPONSE_INVALID,
        `UrbaneBolt's response to our ${operation} request was not in the expected shape: ${error.message}`,
        COURIER_NAME,
        error,
      );
    }
    if (error instanceof CourierError) return error;
    return new CourierError(502, ErrorCode.COURIER_RESPONSE_INVALID, `Unexpected error handling UrbaneBolt's ${operation} response`, COURIER_NAME, error);
  }
}

export function createUrbaneBoltAdapter(config: UrbaneBoltConfig, logger: Logger): CourierAdapter {
  const client = new UrbaneBoltClient(config, logger);
  return new UrbaneBoltAdapter(client, config.customerCode, logger);
}
