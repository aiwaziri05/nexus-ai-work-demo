import { z } from 'zod';
import type { ExecutionContext, IntegrationAdapter } from '../capabilities.js';

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

const moneySchema = z.object({
  amountMinorUnits: z.number().int().min(0),
  currency: z.string().length(3),
  taxInclusive: z.boolean().default(true),
});

export const CLINIC_OPERATIONS = {
  LIST_SERVICES: 'clinic.listServices',
  CHECK_APPOINTMENT_SLOTS: 'clinic.checkAppointmentSlots',
  GET_APPOINTMENT: 'clinic.getAppointment',
  BOOK_APPOINTMENT: 'clinic.bookAppointment',
  CANCEL_APPOINTMENT: 'clinic.cancelAppointment',
} as const;

export type ClinicOperationName = (typeof CLINIC_OPERATIONS)[keyof typeof CLINIC_OPERATIONS];

export const listClinicServicesInputSchema = z.object({
  category: z.string().trim().max(64).optional(),
});
export type ListClinicServicesInput = z.infer<typeof listClinicServicesInputSchema>;

export const clinicServiceItemSchema = z.object({
  serviceId: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  description: z.string(),
  durationMinutes: z.number().int().min(10).max(240),
  price: moneySchema,
  specialistIds: z.array(z.string()),
  hmoAccepted: z.boolean().default(true),
});

export const listClinicServicesOutputSchema = z.object({
  clinicName: z.string(),
  currency: z.string().length(3),
  services: z.array(clinicServiceItemSchema),
  specialists: z.array(
    z.object({
      specialistId: z.string(),
      name: z.string(),
      specialty: z.string(),
    }),
  ),
  insuranceAccepted: z.array(z.string()),
  retrievedAt: z.string().datetime(),
});
export type ListClinicServicesOutput = z.infer<typeof listClinicServicesOutputSchema>;

export const checkAppointmentSlotsInputSchema = z.object({
  date: isoDateSchema,
  serviceId: z.string().trim().min(1).optional(),
  specialistId: z.string().trim().min(1).optional(),
});
export type CheckAppointmentSlotsInput = z.infer<typeof checkAppointmentSlotsInputSchema>;

export const checkAppointmentSlotsOutputSchema = z.object({
  date: isoDateSchema,
  timezone: z.string(),
  slots: z.array(
    z.object({
      slotId: z.string(),
      startTime: z.string(),
      endTime: z.string(),
      specialistId: z.string(),
      specialistName: z.string(),
      specialty: z.string(),
      available: z.boolean(),
    }),
  ),
  retrievedAt: z.string().datetime(),
});
export type CheckAppointmentSlotsOutput = z.infer<typeof checkAppointmentSlotsOutputSchema>;

export const bookAppointmentInputSchema = z.object({
  serviceId: z.string().trim().min(1),
  specialistId: z.string().trim().min(1).optional(),
  date: isoDateSchema,
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Start time must be HH:MM (24-hour format)'),
  patient: z.object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(6).max(32),
    email: z.string().trim().email().optional(),
  }),
  hmoProvider: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(500).optional(),
});
export type BookAppointmentInput = z.infer<typeof bookAppointmentInputSchema>;

export const clinicAppointmentSchema = z.object({
  appointmentId: z.string(),
  confirmationNumber: z.string(),
  status: z.enum(['CONFIRMED', 'CANCELLED', 'COMPLETED']),
  serviceId: z.string(),
  serviceName: z.string(),
  specialistId: z.string(),
  specialistName: z.string(),
  date: isoDateSchema,
  startTime: z.string(),
  endTime: z.string(),
  estimatedPrice: moneySchema,
  patient: z.object({
    firstName: z.string(),
    lastName: z.string(),
    phone: z.string(),
    email: z.string().optional(),
  }),
  hmoProvider: z.string().optional(),
  notes: z.string().optional(),
  createdAt: z.string().datetime(),
});
export type ClinicAppointment = z.infer<typeof clinicAppointmentSchema>;

export const getAppointmentInputSchema = z.object({
  confirmationNumber: z.string().trim().min(2).max(64),
  lastName: z.string().trim().min(1).max(80).optional(),
});
export type GetAppointmentInput = z.infer<typeof getAppointmentInputSchema>;

export const cancelAppointmentInputSchema = z.object({
  confirmationNumber: z.string().trim().min(2).max(64),
  reason: z.string().trim().max(300).optional(),
});
export type CancelAppointmentInput = z.infer<typeof cancelAppointmentInputSchema>;

export const cancelAppointmentOutputSchema = z.object({
  confirmationNumber: z.string(),
  status: z.literal('CANCELLED'),
  cancelledAt: z.string().datetime(),
});
export type CancelAppointmentOutput = z.infer<typeof cancelAppointmentOutputSchema>;

export interface ClinicOperations<TCredential = Record<string, unknown>, TConfig = Record<string, unknown>>
  extends IntegrationAdapter<TCredential, TConfig> {
  readonly domain: 'clinic';

  listServices(
    input: ListClinicServicesInput,
    credential: TCredential,
    vendorConfig: TConfig,
    ctx: ExecutionContext,
  ): Promise<ListClinicServicesOutput>;

  checkAppointmentSlots(
    input: CheckAppointmentSlotsInput,
    credential: TCredential,
    vendorConfig: TConfig,
    ctx: ExecutionContext,
  ): Promise<CheckAppointmentSlotsOutput>;

  getAppointment(
    input: GetAppointmentInput,
    credential: TCredential,
    vendorConfig: TConfig,
    ctx: ExecutionContext,
  ): Promise<ClinicAppointment>;

  bookAppointment(
    input: BookAppointmentInput,
    credential: TCredential,
    vendorConfig: TConfig,
    ctx: ExecutionContext,
  ): Promise<ClinicAppointment>;

  cancelAppointment(
    input: CancelAppointmentInput,
    credential: TCredential,
    vendorConfig: TConfig,
    ctx: ExecutionContext,
  ): Promise<CancelAppointmentOutput>;
}
