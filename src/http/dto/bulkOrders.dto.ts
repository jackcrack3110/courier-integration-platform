import { z } from 'zod';
import { CreateOrderSchema } from './createOrder.dto';

export const MAX_BULK_ORDERS = 100;

export const BulkOrdersSchema = z.object({
  orders: z
    .array(CreateOrderSchema)
    .min(1, 'orders must contain at least 1 order')
    .max(MAX_BULK_ORDERS, `orders cannot contain more than ${MAX_BULK_ORDERS} orders per request`),
});

export type BulkOrdersDto = z.infer<typeof BulkOrdersSchema>;
