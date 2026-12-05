import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export interface MockPmsRoomInventory {
  roomTypeId: string;
  name: string;
  description: string;
  totalRooms: number;
  maxOccupancy: number;
  nightlyRateMinorUnits: number;
  currency: string;
  taxInclusive: boolean;
}

export interface MockPmsReservation {
  reservationId: string;
  confirmationNumber: string;
  status: 'CONFIRMED' | 'CANCELLED';
  roomTypeId: string;
  roomTypeName: string;
  checkInDate: string;
  checkOutDate: string;
  adults: number;
  children: number;
  totalMinorUnits: number;
  currency: string;
  taxInclusive: boolean;
  guest: {
    firstName: string;
    lastName: string;
    email: string;
    phone?: string;
  };
  specialRequests?: string;
  createdAt: string;
}

export interface MockPmsOptions {
  port?: number;
  validApiKeys?: string[];
  propertyName?: string;
  seedDemoBookings?: boolean;
}

export interface MockPmsHandle {
  url: string;
  port: number;
  stats: {
    totalRequests: number;
    createReservationCalls: number;
    availabilityCalls: number;
    rateCalls: number;
  };
  reset(): void;
  close(): Promise<void>;
}

const searchSchema = z.object({
  checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  adults: z.number().int().min(1),
  children: z.number().int().min(0).default(0),
  roomTypeId: z.string().optional(),
});

const rateSchema = z.object({
  checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  roomTypeId: z.string().optional(),
  ratePlanId: z.string().optional(),
});

const createResSchema = z.object({
  roomTypeId: z.string().min(1),
  ratePlanId: z.string().optional(),
  checkInDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  adults: z.number().int().min(1),
  children: z.number().int().min(0).default(0),
  guest: z.object({
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().optional(),
  }),
  specialRequests: z.string().optional(),
});

const DEFAULT_ROOMS: MockPmsRoomInventory[] = [
  {
    roomTypeId: 'standard-queen',
    name: 'Standard Queen Room',
    description:
      'Comfortable queen room with high-speed Wi-Fi, work desk, smart TV, rain shower, and complimentary gym & pool access',
    totalRooms: 8,
    maxOccupancy: 2,
    nightlyRateMinorUnits: 8_500_000, // NGN 85,000.00 in kobo
    currency: 'NGN',
    taxInclusive: true,
  },
  {
    roomTypeId: 'deluxe-king',
    name: 'Deluxe King Room',
    description:
      'Spacious king room with Victoria Island skyline view, Nespresso machine, complimentary buffet breakfast for 2, gym & infinity pool access',
    totalRooms: 6,
    maxOccupancy: 3,
    nightlyRateMinorUnits: 12_500_000, // NGN 125,000.00 in kobo
    currency: 'NGN',
    taxInclusive: true,
  },
  {
    roomTypeId: 'ocean-view-junior-suite',
    name: 'Ocean View Junior Suite',
    description:
      'Balcony overlooking the Atlantic lagoon, king bed, sitting area, complimentary buffet breakfast, 20% spa discount, and late 2 PM checkout',
    totalRooms: 4,
    maxOccupancy: 3,
    nightlyRateMinorUnits: 18_000_000, // NGN 180,000.00 in kobo
    currency: 'NGN',
    taxInclusive: true,
  },
  {
    roomTypeId: 'executive-suite',
    name: 'Executive Suite',
    description:
      'Separate lounge, king bedroom, executive lounge access, complimentary breakfast, and complimentary airport shuttle pickup',
    totalRooms: 3,
    maxOccupancy: 4,
    nightlyRateMinorUnits: 24_000_000, // NGN 240,000.00 in kobo
    currency: 'NGN',
    taxInclusive: true,
  },
  {
    roomTypeId: 'family-connecting',
    name: 'Family Connecting Suite',
    description:
      'Two adjoining rooms (1 king + 2 twin beds), kids welcome kit, complimentary breakfast for up to 4 guests, and pool cabana priority',
    totalRooms: 3,
    maxOccupancy: 5,
    nightlyRateMinorUnits: 29_500_000, // NGN 295,000.00 in kobo
    currency: 'NGN',
    taxInclusive: true,
  },
  {
    roomTypeId: 'presidential-penthouse',
    name: 'Presidential Lagoon Penthouse',
    description:
      'Top-floor 2-bedroom penthouse with private terrace, personal butler, private airport SUV transfer, daily breakfast, and full spa access',
    totalRooms: 1,
    maxOccupancy: 6,
    nightlyRateMinorUnits: 65_000_000, // NGN 650,000.00 in kobo
    currency: 'NGN',
    taxInclusive: true,
  },
];

function computeNights(checkInDate: string, checkOutDate: string): number {
  const start = Date.parse(`${checkInDate}T00:00:00Z`);
  const end = Date.parse(`${checkOutDate}T00:00:00Z`);
  const diff = Math.round((end - start) / 86_400_000);
  return Math.max(1, diff);
}

function listNightDates(checkInDate: string, nights: number): string[] {
  const start = Date.parse(`${checkInDate}T00:00:00Z`);
  return Array.from({ length: nights }, (_, idx) => {
    const d = new Date(start + idx * 86_400_000);
    return d.toISOString().slice(0, 10);
  });
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as unknown;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown, headers?: Record<string, string>): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'X-Simulated-System': 'true',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

export async function startMockPmsServer(options: MockPmsOptions = {}): Promise<MockPmsHandle> {
  const validKeys = new Set(options.validApiKeys ?? ['mock-pms-dev-key']);
  const propertyName = options.propertyName ?? 'Simulated Lagoon Grand Hotel';
  const reservations = new Map<string, MockPmsReservation>();
  let sequence = 1000;

  if (options.seedDemoBookings) {
    const in5Days = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const in8Days = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);
    const in10Days = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const in12Days = new Date(Date.now() + 12 * 86_400_000).toISOString().slice(0, 10);

    const demoBookings: MockPmsReservation[] = [
      {
        reservationId: randomUUID(),
        confirmationNumber: 'LAG-2026-1001',
        status: 'CONFIRMED',
        roomTypeId: 'deluxe-king',
        roomTypeName: 'Deluxe King Room',
        checkInDate: in5Days,
        checkOutDate: in8Days,
        adults: 2,
        children: 0,
        totalMinorUnits: 37_500_000,
        currency: 'NGN',
        taxInclusive: true,
        guest: {
          firstName: 'Amina',
          lastName: 'Bello',
          email: 'amina.bello@example.com',
          phone: '+2348031112222',
        },
        specialRequests: 'High floor, airport pickup at 6 PM',
        createdAt: new Date().toISOString(),
      },
      {
        reservationId: randomUUID(),
        confirmationNumber: 'LAG-2026-1002',
        status: 'CONFIRMED',
        roomTypeId: 'ocean-view-junior-suite',
        roomTypeName: 'Ocean View Junior Suite',
        checkInDate: in10Days,
        checkOutDate: in12Days,
        adults: 2,
        children: 1,
        totalMinorUnits: 36_000_000,
        currency: 'NGN',
        taxInclusive: true,
        guest: {
          firstName: 'Chukwudi',
          lastName: 'Okafor',
          email: 'chukwudi.okafor@example.com',
          phone: '+2348094445555',
        },
        specialRequests: 'Extra baby crib and vegetarian breakfast',
        createdAt: new Date().toISOString(),
      },
    ];
    for (const b of demoBookings) {
      reservations.set(b.confirmationNumber, b);
    }
    sequence = 1002;
  }

  const stats = {
    totalRequests: 0,
    createReservationCalls: 0,
    availabilityCalls: 0,
    rateCalls: 0,
  };

  const countBookedForRoom = (roomTypeId: string, checkIn: string, checkOut: string): number => {
    let count = 0;
    for (const r of reservations.values()) {
      if (r.status !== 'CANCELLED' && r.roomTypeId === roomTypeId) {
        if (r.checkInDate < checkOut && r.checkOutDate > checkIn) {
          count += 1;
        }
      }
    }
    return count;
  };

  const server: Server = createServer(async (req, res) => {
    stats.totalRequests += 1;
    const method = req.method ?? 'GET';
    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    // Optional deterministic fault-injection header for integration testing
    const faultHeader = req.headers['x-mock-fault'];
    const fault = typeof faultHeader === 'string' ? faultHeader : undefined;

    if (fault === '503') {
      sendJson(res, 503, { error: 'Simulated upstream maintenance' });
      return;
    }
    if (fault === '429') {
      sendJson(res, 429, { error: 'Simulated rate limit exceeded' }, { 'Retry-After': '1' });
      return;
    }
    if (fault === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) {
          sendJson(res, 200, { status: 'too-late' });
        }
      }, 6_000);
      return;
    }

    // Auth check on all routes
    const authHeader = req.headers.authorization;
    const token =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';

    if (fault === '401' || !validKeys.has(token)) {
      sendJson(res, 401, { error: 'Unauthorized mock PMS API key' });
      return;
    }

    if (fault === 'schema-drift') {
      sendJson(res, 200, { drifted: true, missingExpectedFields: 'yes' });
      return;
    }

    try {
      if (method === 'GET' && pathname === '/v1/health') {
        sendJson(res, 200, {
          status: 'ok',
          simulated: true,
          propertyName,
          serverTime: new Date().toISOString(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/availability/search') {
        stats.availabilityCalls += 1;
        const body = searchSchema.parse(await readJsonBody(req));
        const nights = computeNights(body.checkInDate, body.checkOutDate);
        const totalGuests = body.adults + body.children;

        const rooms = DEFAULT_ROOMS.filter((room) => {
          if (body.roomTypeId && room.roomTypeId !== body.roomTypeId) {
            return false;
          }
          return room.maxOccupancy >= totalGuests;
        }).map((room) => {
          const booked = countBookedForRoom(room.roomTypeId, body.checkInDate, body.checkOutDate);
          return {
            roomTypeId: room.roomTypeId,
            name: room.name,
            description: room.description,
            availableCount: Math.max(0, room.totalRooms - booked),
            maxOccupancy: room.maxOccupancy,
            nightlyRateMinorUnits: room.nightlyRateMinorUnits,
            totalMinorUnits: room.nightlyRateMinorUnits * nights,
            currency: room.currency,
            taxInclusive: room.taxInclusive,
          };
        });

        sendJson(res, 200, {
          checkInDate: body.checkInDate,
          checkOutDate: body.checkOutDate,
          nights,
          rooms,
          sourceTimestamp: new Date().toISOString(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/rates/quote') {
        stats.rateCalls += 1;
        const body = rateSchema.parse(await readJsonBody(req));
        const nights = computeNights(body.checkInDate, body.checkOutDate);
        const dates = listNightDates(body.checkInDate, nights);

        const rooms = DEFAULT_ROOMS.filter(
          (room) => !body.roomTypeId || room.roomTypeId === body.roomTypeId,
        );

        const quotes = rooms.flatMap((room) => {
          const plans = [
            {
              ratePlanId: 'BAR',
              ratePlanName: 'Best Available Rate',
              multiplier: 1.0,
              cancellationPolicy: 'Free cancellation up to 24h before check-in',
            },
            {
              ratePlanId: 'BB',
              ratePlanName: 'Bed & Breakfast',
              multiplier: 1.15,
              cancellationPolicy: 'Free cancellation up to 48h before check-in',
            },
          ].filter((p) => !body.ratePlanId || p.ratePlanId === body.ratePlanId);

          return plans.map((plan) => {
            const nightly = Math.round(room.nightlyRateMinorUnits * plan.multiplier);
            return {
              roomTypeId: room.roomTypeId,
              roomTypeName: room.name,
              ratePlanId: plan.ratePlanId,
              ratePlanName: plan.ratePlanName,
              nightlyBreakdown: dates.map((date) => ({ date, amountMinorUnits: nightly })),
              totalMinorUnits: nightly * nights,
              currency: room.currency,
              taxInclusive: room.taxInclusive,
              cancellationPolicy: plan.cancellationPolicy,
            };
          });
        });

        sendJson(res, 200, {
          checkInDate: body.checkInDate,
          checkOutDate: body.checkOutDate,
          quotes,
          sourceTimestamp: new Date().toISOString(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/v1/reservations') {
        const email = urlObj.searchParams.get('guestEmail');
        const checkIn = urlObj.searchParams.get('checkInDate');
        const found = Array.from(reservations.values()).find(
          (r) =>
            (!email || r.guest.email.toLowerCase() === email.toLowerCase()) &&
            (!checkIn || r.checkInDate === checkIn),
        );
        if (!found) {
          sendJson(res, 404, { error: 'Reservation not found' });
          return;
        }
        sendJson(res, 200, found);
        return;
      }

      if (method === 'GET' && pathname.startsWith('/v1/reservations/')) {
        const confirmationNumber = decodeURIComponent(pathname.slice('/v1/reservations/'.length));
        const found = reservations.get(confirmationNumber);
        if (!found) {
          sendJson(res, 404, { error: 'Reservation not found' });
          return;
        }
        sendJson(res, 200, found);
        return;
      }

      if (method === 'POST' && pathname === '/v1/reservations') {
        stats.createReservationCalls += 1;
        const body = createResSchema.parse(await readJsonBody(req));
        const room = DEFAULT_ROOMS.find((r) => r.roomTypeId === body.roomTypeId);
        if (!room) {
          sendJson(res, 404, { error: `Unknown roomTypeId: ${body.roomTypeId}` });
          return;
        }

        const booked = countBookedForRoom(room.roomTypeId, body.checkInDate, body.checkOutDate);
        if (booked >= room.totalRooms) {
          sendJson(res, 409, { error: `Room type ${room.roomTypeId} is sold out for selected dates` });
          return;
        }

        const nights = computeNights(body.checkInDate, body.checkOutDate);
        const multiplier = body.ratePlanId === 'BB' ? 1.15 : 1.0;
        const totalMinorUnits = Math.round(room.nightlyRateMinorUnits * multiplier) * nights;

        sequence += 1;
        const confirmationNumber = `MOCK-${sequence}`;
        const created: MockPmsReservation = {
          reservationId: randomUUID(),
          confirmationNumber,
          status: 'CONFIRMED',
          roomTypeId: room.roomTypeId,
          roomTypeName: room.name,
          checkInDate: body.checkInDate,
          checkOutDate: body.checkOutDate,
          adults: body.adults,
          children: body.children,
          totalMinorUnits,
          currency: room.currency,
          taxInclusive: room.taxInclusive,
          guest: body.guest,
          specialRequests: body.specialRequests,
          createdAt: new Date().toISOString(),
        };
        reservations.set(confirmationNumber, created);
        sendJson(res, 201, created);
        return;
      }

      sendJson(res, 404, { error: `Unknown route ${method} ${pathname}` });
    } catch (err) {
      if (err instanceof z.ZodError) {
        sendJson(res, 400, { error: 'Invalid request body', issues: err.issues });
        return;
      }
      sendJson(res, 500, { error: 'Internal mock PMS error' });
    }
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    stats,
    reset() {
      reservations.clear();
      sequence = 1000;
      stats.totalRequests = 0;
      stats.createReservationCalls = 0;
      stats.availabilityCalls = 0;
      stats.rateCalls = 0;
    },
    async close() {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}
