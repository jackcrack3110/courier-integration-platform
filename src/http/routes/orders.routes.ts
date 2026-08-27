import { Router } from 'express';
import * as ordersController from '../controllers/orders.controller';
import { BulkOrdersSchema } from '../dto/bulkOrders.dto';
import { CreateOrderSchema } from '../dto/createOrder.dto';
import { validateBody } from '../middleware/validate';

export const ordersRouter = Router();

// Bulk routes are registered before the /:order_id/* routes so a request
// path starting with "bulk" is never shadowed by the order_id param routes
// (order_id is caller-chosen and could theoretically collide otherwise).
ordersRouter.post('/bulk', validateBody(BulkOrdersSchema), ordersController.bulkCreateOrders);
ordersRouter.get('/bulk/:batch_id', ordersController.getBulkBatch);

ordersRouter.post('/', validateBody(CreateOrderSchema), ordersController.createOrder);
ordersRouter.get('/:order_id/track', ordersController.trackOrder);
ordersRouter.post('/:order_id/cancel', ordersController.cancelOrder);
