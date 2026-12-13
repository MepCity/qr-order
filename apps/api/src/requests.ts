import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { PAYMENT_METHODS } from '@qr/domain';

const note = z
  .string()
  .normalize()
  .trim()
  .refine((s) => !s.includes('\0') && [...s].length <= 300)
  .default('');
export const codeSchema = z.string().regex(/^[a-z0-9-]{3,64}$/);
export const requestKey = z.uuid();
export const basket = z.strictObject({
  payment: z.enum(PAYMENT_METHODS),
  policyVersion: z.int().positive(),
  note,
  items: z
    .array(
      z.strictObject({
        productId: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[a-z0-9-]+$/),
        expectedUnitMinor: z.int().positive(),
        quantity: z.int().min(1).max(20),
        note,
      }),
    )
    .min(1)
    .max(40),
});
export type Basket = z.output<typeof basket>;
export function parse<T extends z.ZodType>(schema: T, raw: unknown): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) throw new BadRequestException('INVALID_REQUEST');
  return result.data;
}
