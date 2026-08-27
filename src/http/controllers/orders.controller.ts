import { NextFunction, Request, Response } from 'express';
import * as bulkOrderService from '../../services/bulkOrder.service';
import * as orderService from '../../services/order.service';
import { toBatchResponseDto, toBulkAcceptedResponseDto } from '../dto/bulkResponse.dto';
import { BulkOrdersDto } from '../dto/bulkOrders.dto';
import { CreateOrderDto, toNormalizedShipmentInput } from '../dto/createOrder.dto';
import { toOrderResponseDto, toTrackOrderResponseDto } from '../dto/orderResponse.dto';

export async function createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const dto = req.body as CreateOrderDto;
    const input = toNormalizedShipmentInput(dto);
    const { order, created } = await orderService.createOrder(dto.courier_partner, input, req.log);
    res.status(created ? 201 : 200).json(toOrderResponseDto(order));
  } catch (error) {
    next(error);
  }
}

export async function trackOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { order_id } = req.params;
    const { order, events } = await orderService.trackOrder(order_id as string, req.log);
    res.status(200).json(toTrackOrderResponseDto(order, events));
  } catch (error) {
    next(error);
  }
}

export async function cancelOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { order_id } = req.params;
    const order = await orderService.cancelOrder(order_id as string, req.log);
    res.status(200).json(toOrderResponseDto(order));
  } catch (error) {
    next(error);
  }
}

export async function bulkCreateOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const dto = req.body as BulkOrdersDto;
    const batch = await bulkOrderService.submitBatch(dto.orders);
    res.status(202).json(toBulkAcceptedResponseDto(batch));
  } catch (error) {
    next(error);
  }
}

export async function getBulkBatch(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { batch_id } = req.params;
    const batch = await bulkOrderService.getBatch(batch_id as string);
    res.status(200).json(toBatchResponseDto(batch));
  } catch (error) {
    next(error);
  }
}
