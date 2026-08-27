import { z } from 'zod';

/**
 * The unified, courier-agnostic request/response schema every consumer of
 * this API integrates against. Field names are snake_case on the wire (REST
 * convention, matches `order_id` / `courier_partner` from the spec) and
 * mapped to camelCase domain types in couriers/types.ts at the service
 * boundary - see toNormalizedShipmentInput in createOrder.dto.ts.
 */
export const PartySchema = z.object({
  name: z.string().min(1).max(200),
  phone: z
    .string()
    .regex(/^\d{7,15}$/, 'phone must be 7-15 digits, no country code prefix or symbols'),
  email: z.string().email().optional(),
  address_line1: z.string().min(1).max(300),
  address_line2: z.string().max(300).optional(),
  city: z.string().min(1).max(100),
  state: z.string().min(1).max(100),
  pincode: z.string().regex(/^\d{4,10}$/, 'pincode must be 4-10 digits'),
  country: z.string().length(2).default('IN'),
});

export const PackageSchema = z.object({
  weight_kg: z.number().positive(),
  length_cm: z.number().positive(),
  breadth_cm: z.number().positive(),
  height_cm: z.number().positive(),
  quantity: z.number().int().positive(),
  description: z.string().min(1).max(500),
  declared_value: z.number().nonnegative(),
  invoice_number: z.string().min(1).max(100),
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'invoice_date must be YYYY-MM-DD'),
});

export const PaymentSchema = z
  .object({
    mode: z.enum(['COD', 'PREPAID']),
    collectable_value: z.number().nonnegative().optional(),
  })
  .superRefine((payment, ctx) => {
    if (payment.mode === 'COD' && !(payment.collectable_value && payment.collectable_value > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['collectable_value'],
        message: 'collectable_value must be a positive number when payment.mode is COD',
      });
    }
  });

export const ServiceTypeSchema = z.enum(['STANDARD', 'EXPRESS', 'SAME_DAY']).optional();

export type PartyDto = z.infer<typeof PartySchema>;
export type PackageDto = z.infer<typeof PackageSchema>;
export type PaymentDto = z.infer<typeof PaymentSchema>;
