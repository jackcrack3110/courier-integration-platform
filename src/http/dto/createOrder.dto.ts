import { z } from 'zod';
import { NormalizedParty, NormalizedShipmentInput } from '../../couriers/types';
import { PackageSchema, PartyDto, PartySchema, PaymentSchema, ServiceTypeSchema } from './common.dto';

export const CreateOrderSchema = z.object({
  order_id: z.string().min(1).max(100),
  courier_partner: z.string().min(1).max(50),
  service_type: ServiceTypeSchema,
  payment: PaymentSchema,
  package: PackageSchema,
  pickup: PartySchema,
  delivery: PartySchema,
  return_to: PartySchema.optional(),
});

export type CreateOrderDto = z.infer<typeof CreateOrderSchema>;

function toNormalizedParty(dto: PartyDto): NormalizedParty {
  return {
    name: dto.name,
    phone: dto.phone,
    email: dto.email,
    addressLine1: dto.address_line1,
    addressLine2: dto.address_line2,
    city: dto.city,
    state: dto.state,
    pincode: dto.pincode,
    country: dto.country,
  };
}

/** The one place a validated wire-format request becomes the internal, courier-agnostic domain type every adapter consumes. */
export function toNormalizedShipmentInput(dto: CreateOrderDto): NormalizedShipmentInput {
  return {
    orderId: dto.order_id,
    pickup: toNormalizedParty(dto.pickup),
    delivery: toNormalizedParty(dto.delivery),
    returnTo: dto.return_to ? toNormalizedParty(dto.return_to) : undefined,
    package: {
      weightKg: dto.package.weight_kg,
      lengthCm: dto.package.length_cm,
      breadthCm: dto.package.breadth_cm,
      heightCm: dto.package.height_cm,
      quantity: dto.package.quantity,
      description: dto.package.description,
      declaredValue: dto.package.declared_value,
      invoiceNumber: dto.package.invoice_number,
      invoiceDate: dto.package.invoice_date,
    },
    paymentMode: dto.payment.mode,
    collectableValue: dto.payment.collectable_value,
    serviceType: dto.service_type,
  };
}
