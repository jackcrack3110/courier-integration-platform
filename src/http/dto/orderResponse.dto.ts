import { Order, TrackingEvent } from '@prisma/client';

export interface OrderResponseDto {
  order_id: string;
  courier_partner: string;
  status: string;
  courier_order_id: string | null;
  awb_number: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export function toOrderResponseDto(order: Order): OrderResponseDto {
  return {
    order_id: order.orderId,
    courier_partner: order.courierPartner,
    status: order.status,
    courier_order_id: order.courierOrderId,
    awb_number: order.awbNumber,
    failure_reason: order.failureReason,
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

export interface TrackingEventDto {
  status: string;
  occurred_at: string;
  recorded_at: string;
}

export interface TrackOrderResponseDto extends OrderResponseDto {
  tracking_history: TrackingEventDto[];
}

export function toTrackOrderResponseDto(order: Order, events: TrackingEvent[]): TrackOrderResponseDto {
  return {
    ...toOrderResponseDto(order),
    tracking_history: events.map((event) => ({
      status: event.status,
      occurred_at: event.occurredAt.toISOString(),
      recorded_at: event.createdAt.toISOString(),
    })),
  };
}
