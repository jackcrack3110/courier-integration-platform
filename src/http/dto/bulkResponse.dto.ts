import { Batch } from '@prisma/client';
import { BatchItemWithOrder } from '../../db/repositories/batch.repository';

export interface BulkAcceptedResponseDto {
  batch_id: string;
  total_orders: number;
  status: string;
  status_url: string;
}

export function toBulkAcceptedResponseDto(batch: Batch): BulkAcceptedResponseDto {
  return {
    batch_id: batch.id,
    total_orders: batch.totalOrders,
    status: batch.status,
    status_url: `/api/v1/orders/bulk/${batch.id}`,
  };
}

export interface BatchItemResponseDto {
  order_id: string;
  status: string;
  courier_partner: string | null;
  courier_order_id: string | null;
  awb_number: string | null;
  error_code: string | null;
  error_message: string | null;
}

export interface BatchResponseDto {
  batch_id: string;
  status: string;
  total_orders: number;
  succeeded: number;
  failed: number;
  pending: number;
  items: BatchItemResponseDto[];
}

export function toBatchResponseDto(batch: Batch & { items: BatchItemWithOrder[] }): BatchResponseDto {
  const items = batch.items.map(
    (item): BatchItemResponseDto => ({
      order_id: item.orderId,
      status: item.status,
      courier_partner: item.order?.courierPartner ?? null,
      courier_order_id: item.order?.courierOrderId ?? null,
      awb_number: item.order?.awbNumber ?? null,
      error_code: item.errorCode,
      error_message: item.errorMessage,
    }),
  );

  return {
    batch_id: batch.id,
    status: batch.status,
    total_orders: batch.totalOrders,
    succeeded: items.filter((item) => item.status === 'SUCCESS').length,
    failed: items.filter((item) => item.status === 'FAILED').length,
    pending: items.filter((item) => item.status === 'PENDING').length,
    items,
  };
}
