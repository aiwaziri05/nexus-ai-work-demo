import { Injectable } from '@nestjs/common';
import {
  CLINIC_OPERATIONS,
  ESCALATION_REASONS,
  HOTEL_OPERATIONS,
  bookAppointmentInputSchema,
  cancelAppointmentInputSchema,
  cancelReservationInputSchema,
  checkAppointmentSlotsInputSchema,
  checkAvailabilityInputSchema,
  createReservationInputSchema,
  getAppointmentInputSchema,
  getReservationInputSchema,
  getRoomRatesInputSchema,
  listClinicServicesInputSchema,
  requestHumanHandoffInputSchema,
  type BusinessToolDefinition,
  type CapabilityMap,
} from '@nexus/contracts';
import type { z } from 'zod';

export interface RegisteredToolSpec {
  definition: BusinessToolDefinition;
  inputSchema: z.ZodType;
}

const TOOL_SPECS: RegisteredToolSpec[] = [
  {
    definition: {
      name: 'hotel_check_availability',
      operation: HOTEL_OPERATIONS.CHECK_AVAILABILITY,
      mode: 'read',
      requiresConfirmation: false,
      description:
        'Check real-time room availability and pricing from the connected hotel PMS for specific check-in and check-out dates.',
      parameters: {
        type: 'object',
        properties: {
          checkInDate: { type: 'string', description: 'Check-in date in YYYY-MM-DD format' },
          checkOutDate: { type: 'string', description: 'Check-out date in YYYY-MM-DD format' },
          adults: { type: 'integer', description: 'Number of adult guests (1-20)' },
          children: { type: 'integer', description: 'Number of child guests (0-20)' },
          roomTypeId: { type: 'string', description: 'Optional specific room category ID' },
        },
        required: ['checkInDate', 'checkOutDate', 'adults'],
      },
    },
    inputSchema: checkAvailabilityInputSchema,
  },
  {
    definition: {
      name: 'hotel_get_room_rates',
      operation: HOTEL_OPERATIONS.GET_ROOM_RATES,
      mode: 'read',
      requiresConfirmation: false,
      description:
        'Retrieve verified room rate plans and nightly pricing breakdowns from the connected hotel PMS.',
      parameters: {
        type: 'object',
        properties: {
          checkInDate: { type: 'string', description: 'Check-in date in YYYY-MM-DD format' },
          checkOutDate: { type: 'string', description: 'Check-out date in YYYY-MM-DD format' },
          roomTypeId: { type: 'string', description: 'Optional room category ID filter' },
          ratePlanId: { type: 'string', description: 'Optional rate plan ID filter' },
        },
        required: ['checkInDate', 'checkOutDate'],
      },
    },
    inputSchema: getRoomRatesInputSchema,
  },
  {
    definition: {
      name: 'hotel_get_reservation',
      operation: HOTEL_OPERATIONS.GET_RESERVATION,
      mode: 'read',
      requiresConfirmation: false,
      description:
        'Look up an existing reservation in the connected hotel PMS by confirmation number or guest email.',
      parameters: {
        type: 'object',
        properties: {
          confirmationNumber: { type: 'string', description: 'Reservation confirmation number' },
          guestEmail: { type: 'string', description: 'Guest email address' },
          checkInDate: { type: 'string', description: 'Optional check-in date (YYYY-MM-DD)' },
        },
        required: [],
      },
    },
    inputSchema: getReservationInputSchema,
  },
  {
    definition: {
      name: 'hotel_create_reservation',
      operation: HOTEL_OPERATIONS.CREATE_RESERVATION,
      mode: 'write',
      requiresConfirmation: true,
      description:
        'Create a hotel reservation in the connected PMS. Always requires explicit guest confirmation before finalizing.',
      parameters: {
        type: 'object',
        properties: {
          roomTypeId: { type: 'string', description: 'Room category ID from checkAvailability' },
          ratePlanId: { type: 'string', description: 'Optional rate plan ID' },
          checkInDate: { type: 'string', description: 'Check-in date (YYYY-MM-DD)' },
          checkOutDate: { type: 'string', description: 'Check-out date (YYYY-MM-DD)' },
          adults: { type: 'integer', description: 'Number of adult guests' },
          children: { type: 'integer', description: 'Number of child guests' },
          guest: {
            type: 'object',
            description: 'Primary guest details',
            properties: {
              firstName: { type: 'string' },
              lastName: { type: 'string' },
              email: { type: 'string' },
              phone: { type: 'string' },
            },
            required: ['firstName', 'lastName', 'email'],
          },
          specialRequests: { type: 'string', description: 'Optional special guest requests' },
        },
        required: ['roomTypeId', 'checkInDate', 'checkOutDate', 'adults', 'guest'],
      },
    },
    inputSchema: createReservationInputSchema,
  },
  {
    definition: {
      name: 'hotel_cancel_reservation',
      operation: HOTEL_OPERATIONS.CANCEL_RESERVATION,
      mode: 'write',
      requiresConfirmation: true,
      description:
        'Cancel an existing hotel reservation in the connected PMS. Always requires explicit guest confirmation.',
      parameters: {
        type: 'object',
        properties: {
          reservationId: { type: 'string', description: 'Reservation UUID from hotel_get_reservation' },
          reason: { type: 'string', description: 'Reason for cancellation' },
        },
        required: ['reservationId', 'reason'],
      },
    },
    inputSchema: cancelReservationInputSchema,
  },
  {
    definition: {
      name: 'clinic_list_services',
      operation: CLINIC_OPERATIONS.LIST_SERVICES,
      mode: 'read',
      requiresConfirmation: false,
      description:
        'List dental clinic treatments, pricing, duration, doctors/specialists, and accepted HMOs/insurance plans.',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            description: 'Optional category filter (Preventive, Cosmetic, Restorative, Endodontics, Orthodontics, Oral Surgery, Pediatric)',
          },
        },
        required: [],
      },
    },
    inputSchema: listClinicServicesInputSchema,
  },
  {
    definition: {
      name: 'clinic_check_appointment_slots',
      operation: CLINIC_OPERATIONS.CHECK_APPOINTMENT_SLOTS,
      mode: 'read',
      requiresConfirmation: false,
      description:
        'Check available dental appointment time slots on a specific date for a service or doctor.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Appointment date in YYYY-MM-DD format' },
          serviceId: { type: 'string', description: 'Optional service ID from clinic_list_services' },
          specialistId: { type: 'string', description: 'Optional specialist/doctor ID' },
        },
        required: ['date'],
      },
    },
    inputSchema: checkAppointmentSlotsInputSchema,
  },
  {
    definition: {
      name: 'clinic_get_appointment',
      operation: CLINIC_OPERATIONS.GET_APPOINTMENT,
      mode: 'read',
      requiresConfirmation: false,
      description: 'Look up an existing patient dental appointment by confirmation number.',
      parameters: {
        type: 'object',
        properties: {
          confirmationNumber: { type: 'string', description: 'Appointment confirmation code (e.g. SMI-2026-2001)' },
          lastName: { type: 'string', description: 'Optional patient last name' },
        },
        required: ['confirmationNumber'],
      },
    },
    inputSchema: getAppointmentInputSchema,
  },
  {
    definition: {
      name: 'clinic_book_appointment',
      operation: CLINIC_OPERATIONS.BOOK_APPOINTMENT,
      mode: 'write',
      requiresConfirmation: true,
      description:
        'Book a patient dental appointment in the clinic EMR. Always requires explicit patient confirmation before finalizing.',
      parameters: {
        type: 'object',
        properties: {
          serviceId: { type: 'string', description: 'Service ID from clinic_list_services' },
          specialistId: { type: 'string', description: 'Optional specialist ID' },
          date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
          startTime: { type: 'string', description: 'Start time in HH:MM 24-hour format (e.g. 10:30)' },
          patient: {
            type: 'object',
            description: 'Patient contact details',
            properties: {
              firstName: { type: 'string' },
              lastName: { type: 'string' },
              phone: { type: 'string' },
              email: { type: 'string' },
            },
            required: ['firstName', 'lastName', 'phone'],
          },
          hmoProvider: { type: 'string', description: 'Optional HMO / insurance provider name' },
          notes: { type: 'string', description: 'Optional symptoms or special notes' },
        },
        required: ['serviceId', 'date', 'startTime', 'patient'],
      },
    },
    inputSchema: bookAppointmentInputSchema,
  },
  {
    definition: {
      name: 'clinic_cancel_appointment',
      operation: CLINIC_OPERATIONS.CANCEL_APPOINTMENT,
      mode: 'write',
      requiresConfirmation: true,
      description:
        'Cancel an existing patient dental appointment. Always requires explicit patient confirmation.',
      parameters: {
        type: 'object',
        properties: {
          confirmationNumber: { type: 'string', description: 'Appointment confirmation number' },
          reason: { type: 'string', description: 'Reason for cancellation' },
        },
        required: ['confirmationNumber'],
      },
    },
    inputSchema: cancelAppointmentInputSchema,
  },
  {
    definition: {
      name: 'request_human_handoff',
      operation: 'system.escalateToHuman',
      mode: 'escalation',
      requiresConfirmation: false,
      description:
        'Escalate and transfer the guest to a human front-desk agent when requested, when the PMS is unavailable, when payment card handling is needed, or when an operation is not supported.',
      parameters: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            enum: ESCALATION_REASONS,
            description: 'Structured escalation category',
          },
          summary: {
            type: 'string',
            description: 'Concise summary for the receiving human agent',
          },
        },
        required: ['reason', 'summary'],
      },
    },
    inputSchema: requestHumanHandoffInputSchema,
  },
];

@Injectable()
export class ToolCatalogService {
  private readonly specByName = new Map<string, RegisteredToolSpec>(
    TOOL_SPECS.map((spec) => [spec.definition.name, spec]),
  );

  public getSpec(toolName: string): RegisteredToolSpec | undefined {
    return this.specByName.get(toolName);
  }

  /**
   * Computes the strict runtime intersection of:
   * 1. Vendor adapter supported capabilities
   * 2. Tenant integration enabled capabilities & readOnlyMode
   * 3. Tenant agentConfig allowedTools allowlist
   */
  public resolveEffectiveTools(params: {
    adapterCapabilities: CapabilityMap;
    enabledCapabilities: string[];
    readOnlyMode: boolean;
    allowedTools: string[];
  }): BusinessToolDefinition[] {
    const result: BusinessToolDefinition[] = [];

    for (const spec of TOOL_SPECS) {
      const def = spec.definition;

      if (def.mode === 'escalation') {
        if (params.allowedTools.length === 0 || params.allowedTools.includes(def.name)) {
          result.push(def);
        }
        continue;
      }

      if (!params.allowedTools.includes(def.name)) {
        continue;
      }

      const cap = params.adapterCapabilities[def.operation];
      if (!cap || !cap.supported) {
        continue;
      }

      if (params.readOnlyMode && cap.mode === 'write') {
        continue;
      }

      if (!params.enabledCapabilities.includes(def.operation)) {
        continue;
      }

      result.push(def);
    }

    return result;
  }
}
