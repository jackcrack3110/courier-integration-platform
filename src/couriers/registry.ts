import { courierConfig } from '../config/couriers.config';
import { logger } from '../lib/logger';
import { CourierAdapter } from './types';
import { createMockCourierAdapter } from './mock/adapter';
import { createUrbaneBoltAdapter } from './urbanebolt/adapter';

/**
 * The single place a new courier partner gets plugged in. To add one:
 *
 *   1. Implement `CourierAdapter` in couriers/<name>/adapter.ts (see
 *      urbanebolt/ or mock/ for the shape).
 *   2. Add its config to config/couriers.config.ts, sourced from env.
 *   3. Add one line below mapping its `courier_partner` key to a factory.
 *
 * Nothing else changes: controllers, routes, DTOs, and services all depend
 * only on the `CourierAdapter` interface and the `courier_partner` string the
 * caller sent - never on a concrete courier.
 */
const factories: Record<string, () => CourierAdapter> = {
  urbanebolt: () => createUrbaneBoltAdapter(courierConfig.urbanebolt, logger),
  mockcourier: () => createMockCourierAdapter(courierConfig.mockcourier, logger),
};

const instances = new Map<string, CourierAdapter>();

export function getSupportedCouriers(): string[] {
  return Object.keys(factories);
}

export function isSupportedCourier(courierPartner: string): boolean {
  return Object.prototype.hasOwnProperty.call(factories, courierPartner.toLowerCase());
}

/** Adapters are stateless HTTP clients (bar MockCourier's demo state) - one shared instance per courier is safe and avoids re-parsing config on every request. */
export function getCourierAdapter(courierPartner: string): CourierAdapter {
  const key = courierPartner.toLowerCase();
  const factory = factories[key];
  if (!factory) {
    throw new Error(
      `getCourierAdapter called with unsupported courier "${courierPartner}" - callers must check isSupportedCourier() first`,
    );
  }
  if (!instances.has(key)) {
    instances.set(key, factory());
  }
  return instances.get(key)!;
}
