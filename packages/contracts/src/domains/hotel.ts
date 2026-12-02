import { z } from 'zod';
import type { ExecutionContext, IntegrationAdapter } from '../capabilities.js';

export const HOTEL_OPERATIONS = {
  CHECK_AVAILABILITY: 'hotel.checkAvailability',
  GET_ROOM_RATES: 'hotel.getRoomRates',
  GET_RESERVATION: 'hotel.getReservation',
  CREATE_RESERVATION: 'hotel.createReservation',
  CANCEL_RESERVATION: 'hotel.cancelReservation',
} as const;

export type HotelOperationName = (typeof HOTEL_OPERATIONS)[keyof typeof HOTEL_OPERATIONS];

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const isoDateString = z
  .string()
  .regex(isoDateRegex, 'Must be an ISO calendar date (YYYY-MM-DD)');

export const checkAvailabilityInputSchema = z
  .object({
    checkInDate: isoDateString,
    checkOutDate: isoDateString,
    adults: z.number().int().min(1).max(20),
    children: z.number().int().min(0).max(20).default(0),
    roomTypeId: z.string().trim().min(1).optional(),
  })
  .refine((val) => val.checkOutDate > val.checkInDate, {
    message: 'checkOutDate must be strictly after checkInDate',
    path: ['checkOutDate'],
  });

export type CheckAvailabilityInput = z.infer<typeof checkAvailabilityInputSchema>;

export const availableRoomTypeSchema = z.object({
  roomTypeId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  availableCount: z.number().int().min(0),
  maxOccupancy: z.number().int().min(1),
  nightlyRateMinorUnits: z.number().int().min(0),
  totalMinorUnits: z.number().int().min(0),
  currency: z.string().length(3),
  taxInclusive: z.boolean(),
});

export const availabilityResultSchema = z.object({
  checkInDate: isoDateString,
  checkOutDate: isoDateString,
  nights: z.number().int().min(1),
  rooms: z.array(availableRoomTypeSchema),
  sourceTimestamp: z.string().min(1),
});

export type AvailabilityResult = z.infer<typeof availabilityResultSchema>;

export const getRoomRatesInputSchema = z
  .object({
    checkInDate: isoDateString,
    checkOutDate: isoDateString,
    roomTypeId: z.string().trim().min(1).optional(),
    ratePlanId: z.string().trim().min(1).optional(),
  })
  .refine((val) => val.checkOutDate > val.checkInDate, {
    message: 'checkOutDate must be strictly after checkInDate',
    path: ['checkOutDate'],
  });

export type GetRoomRatesInput = z.infer<typeof getRoomRatesInputSchema>;

export const rateQuoteSchema = z.object({
  roomTypeId: z.string().min(1),
  roomTypeName: z.string().min(1),
  ratePlanId: z.string().min(1),
  ratePlanName: z.string().min(1),
  nightlyBreakdown: z.array(
    z.object({
      date: isoDateString,
      amountMinorUnits: z.number().int().min(0),
    }),
  ),
  totalMinorUnits: z.number().int().min(0),
  currency: z.string().length(3),
  taxInclusive: z.boolean(),
  cancellationPolicy: z.string().optional(),
});

export const roomRatesResultSchema = z.object({
  checkInDate: isoDateString,
  checkOutDate: isoDateString,
  quotes: z.array(rateQuoteSchema),
  sourceTimestamp: z.string().min(1),
});

export type RoomRatesResult = z.infer<typeof roomRatesResultSchema>;

export const getReservationInputSchema = z
  .object({
    confirmationNumber: z.string().trim().min(1).optional(),
    guestEmail: z.string().trim().email().optional(),
    checkInDate: isoDateString.optional(),
  })
  .refine((val) => Boolean(val.confirmationNumber || val.guestEmail), {
    message: 'Either confirmationNumber or guestEmail must be provided',
  });

export type GetReservationInput = z.infer<typeof getReservationInputSchema>;

export const guestInfoSchema = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  email: z.string().trim().email(),
  phone: z.string().trim().min(6).max(32).optional(),
});

export const reservationRecordSchema = z.object({
  reservationId: z.string().min(1),
  confirmationNumber: z.string().min(1),
  status: z.enum(['CONFIRMED', 'PENDING', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED']),
  roomTypeId: z.string().min(1),
  roomTypeName: z.string().min(1),
  checkInDate: isoDateString,
  checkOutDate: isoDateString,
  adults: z.number().int().min(1),
  children: z.number().int().min(0),
  totalMinorUnits: z.number().int().min(0),
  currency: z.string().length(3),
  taxInclusive: z.boolean(),
  guest: guestInfoSchema,
  specialRequests: z.string().optional(),
  createdAt: z.string().min(1),
});

export type ReservationRecord = z.infer<typeof reservationRecordSchema>;

export const createReservationInputSchema = z
  .object({
    roomTypeId: z.string().trim().min(1),
    ratePlanId: z.string().trim().min(1).optional(),
    checkInDate: isoDateString,
    checkOutDate: isoDateString,
    adults: z.number().int().min(1).max(20),
    children: z.number().int().min(0).max(20).default(0),
    guest: guestInfoSchema,
    specialRequests: z.string().trim().max(500).optional(),
  })
  .refine((val) => val.checkOutDate > val.checkInDate, {
    message: 'checkOutDate must be strictly after checkInDate',
    path: ['checkOutDate'],
  });

export type CreateReservationInput = z.infer<typeof createReservationInputSchema>;

export const cancelReservationInputSchema = z.object({
  reservationId: z.string().trim().min(1),
  reason: z.string().trim().min(1).max(300),
});

export type CancelReservationInput = z.infer<typeof cancelReservationInputSchema>;

export const cancellationResultSchema = z.object({
  reservationId: z.string().min(1),
  status: z.literal('CANCELLED'),
  cancelledAt: z.string().min(1),
});

export type CancellationResult = z.infer<typeof cancellationResultSchema>;

export interface HotelOperations<TCredential = unknown, TConfig = Record<string, unknown>>
  extends IntegrationAdapter<TCredential, TConfig> {
  readonly domain: 'hotel';

  checkAvailability(
    input: CheckAvailabilityInput,
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<AvailabilityResult>;

  getRoomRates(
    input: GetRoomRatesInput,
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<RoomRatesResult>;

  getReservation(
    input: GetReservationInput,
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord | null>;

  createReservation?(
    input: CreateReservationInput,
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<ReservationRecord>;

  cancelReservation?(
    input: CancelReservationInput,
    credential: TCredential,
    config: TConfig,
    ctx: ExecutionContext,
  ): Promise<CancellationResult>;
}
