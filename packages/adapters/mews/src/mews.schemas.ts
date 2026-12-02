import { z } from 'zod';

export const mewsCredentialSchema = z.object({
  clientToken: z.string().min(10),
  accessToken: z.string().min(10),
});
export type MewsCredential = z.infer<typeof mewsCredentialSchema>;

export const mewsConfigSchema = z.object({
  baseUrl: z.string().url().default('https://api.mews-demo.com'),
  clientName: z.string().trim().min(2).max(120).default('NexusAIPlatform 0.1.0'),
  serviceId: z.string().uuid().optional(),
  defaultRateId: z.string().uuid().optional(),
  enterpriseId: z.string().uuid().optional(),
});
export type MewsConfig = z.infer<typeof mewsConfigSchema>;

const localizedStringMap = z.record(z.string(), z.string()).nullable().optional();

export const mewsConfigurationResponseSchema = z.object({
  Enterprise: z.object({
    Id: z.string().min(1),
    Name: z.string().min(1),
    TimeZoneIdentifier: z.string().min(1),
    Pricing: z.enum(['Gross', 'Net']).default('Gross'),
    Currencies: z
      .array(
        z.object({
          Currency: z.string().length(3),
          IsDefault: z.boolean(),
        }),
      )
      .default([]),
  }),
});
export type MewsConfigurationResponse = z.infer<typeof mewsConfigurationResponseSchema>;

export const mewsServicesResponseSchema = z.object({
  Services: z.array(
    z.object({
      Id: z.string().min(1),
      IsActive: z.boolean(),
      Name: z.string().nullable().optional(),
      Names: localizedStringMap,
      Data: z
        .object({
          Discriminator: z.string(),
        })
        .nullable()
        .optional(),
    }),
  ),
});

export const mewsResourceCategoriesResponseSchema = z.object({
  ResourceCategories: z.array(
    z.object({
      Id: z.string().min(1),
      ServiceId: z.string().min(1),
      IsActive: z.boolean(),
      Names: localizedStringMap,
      ShortNames: localizedStringMap,
      Descriptions: localizedStringMap,
      Capacity: z.number().int().min(0).default(1),
      ExtraCapacity: z.number().int().min(0).default(0),
    }),
  ),
});

export const mewsAgeCategoriesResponseSchema = z.object({
  AgeCategories: z.array(
    z.object({
      Id: z.string().min(1),
      Classification: z.string(),
      IsActive: z.boolean(),
      MinimalAge: z.number().nullable().optional(),
      MaximalAge: z.number().nullable().optional(),
    }),
  ),
});

export const mewsRatesResponseSchema = z.object({
  Rates: z.array(
    z.object({
      Id: z.string().min(1),
      ServiceId: z.string().min(1),
      IsActive: z.boolean(),
      IsEnabled: z.boolean(),
      IsPublic: z.boolean().optional().default(false),
      IsDefault: z.boolean().optional().default(false),
      Type: z.string().optional().default('Public'),
      Name: z.string().nullable().optional(),
      Names: localizedStringMap,
    }),
  ),
});

export const mewsAvailabilityResponseSchema = z.object({
  TimeUnitStartsUtc: z.array(z.string()),
  ResourceCategoryAvailabilities: z.array(
    z.object({
      ResourceCategoryId: z.string().min(1),
      Metrics: z.object({
        UsableResources: z.array(z.number()).default([]),
        ActiveResources: z.array(z.number()).default([]),
        OutOfOrderBlocks: z.array(z.number()).default([]),
        ConfirmedReservations: z.array(z.number()).default([]),
        OptionalReservations: z.array(z.number()).default([]),
        AllocatedBlockAvailability: z.array(z.number()).default([]),
      }),
    }),
  ),
});

const mewsAmountPriceSchema = z.object({
  Currency: z.string().length(3),
  NetValue: z.number(),
  GrossValue: z.number(),
});

export const mewsRatePricingResponseSchema = z.object({
  Currency: z.string().length(3),
  TimeUnitStartsUtc: z.array(z.string()),
  BaseAmountPrices: z.array(mewsAmountPriceSchema).default([]),
  CategoryPrices: z
    .array(
      z.object({
        CategoryId: z.string().min(1),
        AmountPrices: z.array(mewsAmountPriceSchema).default([]),
      }),
    )
    .default([]),
});

export const mewsReservationItemSchema = z.object({
  Id: z.string().min(1),
  ServiceId: z.string().min(1),
  AccountId: z.string().nullable().optional(),
  CustomerId: z.string().nullable().optional(),
  Number: z.string().min(1),
  State: z.string().min(1),
  RateId: z.string().nullable().optional(),
  RequestedResourceCategoryId: z.string().nullable().optional(),
  RequestedCategoryId: z.string().nullable().optional(),
  ScheduledStartUtc: z.string().nullable().optional(),
  StartUtc: z.string().nullable().optional(),
  ScheduledEndUtc: z.string().nullable().optional(),
  EndUtc: z.string().nullable().optional(),
  CreatedUtc: z.string().min(1),
  Notes: z.string().nullable().optional(),
  PersonCounts: z
    .array(
      z.object({
        AgeCategoryId: z.string().min(1),
        Count: z.number().int().min(0),
      }),
    )
    .default([]),
});
export type MewsReservationItem = z.infer<typeof mewsReservationItemSchema>;

export const mewsReservationsGetAllResponseSchema = z.object({
  Reservations: z.array(mewsReservationItemSchema),
  Cursor: z.string().nullable().optional(),
});

export const mewsReservationsAddResponseSchema = z.object({
  Reservations: z.array(
    z.object({
      Identifier: z.string().nullable().optional(),
      Reservation: mewsReservationItemSchema,
    }),
  ),
});

export const mewsReservationsCancelResponseSchema = z.object({
  ReservationIds: z.array(z.string()),
});

export const mewsCustomerSchema = z.object({
  Id: z.string().min(1),
  FirstName: z.string().nullable().optional(),
  LastName: z.string().nullable().optional(),
  Email: z.string().nullable().optional(),
  Phone: z.string().nullable().optional(),
});
export type MewsCustomer = z.infer<typeof mewsCustomerSchema>;

export const mewsCustomersGetAllResponseSchema = z.object({
  Customers: z.array(mewsCustomerSchema),
});

export const mewsGeneralWebhookPayloadSchema = z.object({
  EnterpriseId: z.string().optional(),
  IntegrationId: z.string().optional(),
  Events: z
    .array(
      z.object({
        Discriminator: z.string().optional(),
        Type: z.string().optional(),
        Value: z
          .object({
            Id: z.string().optional(),
            ServiceOrderId: z.string().optional(),
            State: z.string().optional(),
          })
          .optional(),
      }),
    )
    .default([]),
});

export function pickLocalizedText(
  map: Record<string, string> | null | undefined,
  fallback: string,
): string {
  if (!map) {
    return fallback;
  }
  return (
    map['en-US'] ??
    map['en-GB'] ??
    Object.values(map).find((v) => v.trim().length > 0) ??
    fallback
  );
}
