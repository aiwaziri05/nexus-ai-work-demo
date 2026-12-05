import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';

export interface MockClinicServiceItem {
  serviceId: string;
  name: string;
  category: string;
  description: string;
  durationMinutes: number;
  priceMinorUnits: number;
  currency: string;
  specialistIds: string[];
  hmoAccepted: boolean;
}

export interface MockClinicSpecialist {
  specialistId: string;
  name: string;
  specialty: string;
  dailyStartTimes: string[];
}

export interface MockClinicAppointment {
  appointmentId: string;
  confirmationNumber: string;
  status: 'CONFIRMED' | 'CANCELLED' | 'COMPLETED';
  serviceId: string;
  serviceName: string;
  specialistId: string;
  specialistName: string;
  date: string;
  startTime: string;
  endTime: string;
  priceMinorUnits: number;
  currency: string;
  patient: {
    firstName: string;
    lastName: string;
    phone: string;
    email?: string;
  };
  hmoProvider?: string;
  notes?: string;
  createdAt: string;
}

export interface MockClinicOptions {
  port?: number;
  validApiKeys?: string[];
  clinicName?: string;
  seedDemoAppointments?: boolean;
}

export interface MockClinicHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

const DEFAULT_SPECIALISTS: MockClinicSpecialist[] = [
  {
    specialistId: 'dr-amaka-okafor',
    name: 'Dr. Amaka Okafor',
    specialty: 'General & Cosmetic Dentistry',
    dailyStartTimes: ['09:00', '10:30', '12:00', '14:30', '16:00'],
  },
  {
    specialistId: 'dr-tunde-adeyemi',
    name: 'Dr. Tunde Adeyemi',
    specialty: 'Endodontics & Root Canal Therapy',
    dailyStartTimes: ['09:30', '11:30', '14:00', '16:00'],
  },
  {
    specialistId: 'dr-zainab-bello',
    name: 'Dr. Zainab Bello',
    specialty: 'Orthodontics (Braces & Clear Aligners)',
    dailyStartTimes: ['10:00', '12:00', '15:00'],
  },
  {
    specialistId: 'dr-chidi-eze',
    name: 'Dr. Chidi Eze',
    specialty: 'Oral Surgery & Dental Implants',
    dailyStartTimes: ['09:00', '11:00', '13:30', '15:30'],
  },
];

const DEFAULT_SERVICES: MockClinicServiceItem[] = [
  {
    serviceId: 'dental-consultation',
    name: 'Comprehensive Dental Consultation & Digital X-Ray',
    category: 'Preventive',
    description: 'Full oral examination, digital panoramic X-ray, and personalized treatment plan.',
    durationMinutes: 30,
    priceMinorUnits: 2_500_000, // NGN 25,000
    currency: 'NGN',
    specialistIds: ['dr-amaka-okafor', 'dr-tunde-adeyemi', 'dr-chidi-eze'],
    hmoAccepted: true,
  },
  {
    serviceId: 'scaling-polishing',
    name: 'Scaling, Polishing & Airflow Deep Cleaning',
    category: 'Preventive',
    description: 'Ultrasonic plaque & tartar removal with gentle stain polishing.',
    durationMinutes: 45,
    priceMinorUnits: 4_500_000, // NGN 45,000
    currency: 'NGN',
    specialistIds: ['dr-amaka-okafor'],
    hmoAccepted: true,
  },
  {
    serviceId: 'laser-whitening',
    name: 'In-Clinic Laser Teeth Whitening',
    category: 'Cosmetic',
    description: 'Single-visit professional whitening up to 6 shades brighter with sensitivity gel.',
    durationMinutes: 60,
    priceMinorUnits: 18_000_000, // NGN 180,000
    currency: 'NGN',
    specialistIds: ['dr-amaka-okafor'],
    hmoAccepted: false,
  },
  {
    serviceId: 'composite-filling',
    name: 'Tooth-Colored Composite Filling',
    category: 'Restorative',
    description: 'Natural shade-matched resin restoration for cavities and chipped teeth.',
    durationMinutes: 45,
    priceMinorUnits: 5_500_000, // NGN 55,000
    currency: 'NGN',
    specialistIds: ['dr-amaka-okafor', 'dr-tunde-adeyemi'],
    hmoAccepted: true,
  },
  {
    serviceId: 'root-canal',
    name: 'Painless Root Canal Therapy',
    category: 'Endodontics',
    description: 'Microscope-assisted root canal treatment under local anesthesia.',
    durationMinutes: 75,
    priceMinorUnits: 16_500_000, // NGN 165,000
    currency: 'NGN',
    specialistIds: ['dr-tunde-adeyemi'],
    hmoAccepted: true,
  },
  {
    serviceId: 'zirconia-crown',
    name: 'Porcelain / Zirconia Dental Crown',
    category: 'Restorative',
    description: 'Custom-milled high-strength zirconia crown with digital impression scan.',
    durationMinutes: 60,
    priceMinorUnits: 22_000_000, // NGN 220,000
    currency: 'NGN',
    specialistIds: ['dr-amaka-okafor', 'dr-tunde-adeyemi'],
    hmoAccepted: false,
  },
  {
    serviceId: 'orthodontics-braces',
    name: 'Braces & Clear Aligners Assessment',
    category: 'Orthodontics',
    description: '3D intraoral scan and custom orthodontic treatment roadmap.',
    durationMinutes: 45,
    priceMinorUnits: 3_500_000, // NGN 35,000
    currency: 'NGN',
    specialistIds: ['dr-zainab-bello'],
    hmoAccepted: false,
  },
  {
    serviceId: 'emergency-extraction',
    name: 'Emergency Toothache Relief / Simple Extraction',
    category: 'Oral Surgery',
    description: 'Same-day pain management and atraumatic extraction with post-op care.',
    durationMinutes: 40,
    priceMinorUnits: 6_000_000, // NGN 60,000
    currency: 'NGN',
    specialistIds: ['dr-chidi-eze', 'dr-amaka-okafor'],
    hmoAccepted: true,
  },
  {
    serviceId: 'pediatric-checkup',
    name: "Children's Gentle Dental Checkup & Fluoride",
    category: 'Pediatric',
    description: 'Kid-friendly checkup, gentle cleaning, and protective fluoride varnish.',
    durationMinutes: 30,
    priceMinorUnits: 3_000_000, // NGN 30,000
    currency: 'NGN',
    specialistIds: ['dr-amaka-okafor'],
    hmoAccepted: true,
  },
];

const ACCEPTED_HMOS = [
  'AXA Mansard Health',
  'Hygeia HMO',
  'Reliance HMO',
  'Leadway Health',
  'Avon HMO',
];

const bookBodySchema = z.object({
  serviceId: z.string().min(1),
  specialistId: z.string().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  patient: z.object({
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    phone: z.string().min(6),
    email: z.string().email().optional(),
  }),
  hmoProvider: z.string().optional(),
  notes: z.string().optional(),
});

function addMinutes(timeHm: string, mins: number): string {
  const [hStr, mStr] = timeHm.split(':');
  const total = Number(hStr) * 60 + Number(mStr) + mins;
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function startMockClinicServer(
  options: MockClinicOptions = {},
): Promise<MockClinicHandle> {
  const validKeys = new Set(options.validApiKeys ?? ['mock-clinic-dev-key']);
  const clinicName = options.clinicName ?? 'Victoria Island Smile & Dental Clinic';
  const appointments = new Map<string, MockClinicAppointment>();
  let sequence = 2000;

  if (options.seedDemoAppointments) {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const in3Days = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const seeds: MockClinicAppointment[] = [
      {
        appointmentId: randomUUID(),
        confirmationNumber: 'SMI-2026-2001',
        status: 'CONFIRMED',
        serviceId: 'scaling-polishing',
        serviceName: 'Scaling, Polishing & Airflow Deep Cleaning',
        specialistId: 'dr-amaka-okafor',
        specialistName: 'Dr. Amaka Okafor',
        date: tomorrow,
        startTime: '10:30',
        endTime: '11:15',
        priceMinorUnits: 4_500_000,
        currency: 'NGN',
        patient: {
          firstName: 'Funke',
          lastName: 'Adeola',
          phone: '+2348025551111',
          email: 'funke.adeola@example.com',
        },
        hmoProvider: 'AXA Mansard Health',
        notes: 'Routine 6-month cleaning',
        createdAt: new Date().toISOString(),
      },
      {
        appointmentId: randomUUID(),
        confirmationNumber: 'SMI-2026-2002',
        status: 'CONFIRMED',
        serviceId: 'dental-consultation',
        serviceName: 'Comprehensive Dental Consultation & Digital X-Ray',
        specialistId: 'dr-tunde-adeyemi',
        specialistName: 'Dr. Tunde Adeyemi',
        date: in3Days,
        startTime: '11:30',
        endTime: '12:00',
        priceMinorUnits: 2_500_000,
        currency: 'NGN',
        patient: {
          firstName: 'Ibrahim',
          lastName: 'Musa',
          phone: '+2348063334444',
        },
        hmoProvider: 'Hygeia HMO',
        notes: 'Mild lower molar sensitivity',
        createdAt: new Date().toISOString(),
      },
    ];
    for (const appt of seeds) {
      appointments.set(appt.confirmationNumber, appt);
    }
    sequence = 2002;
  }

  const isSlotBooked = (specialistId: string, date: string, startTime: string): boolean => {
    for (const a of appointments.values()) {
      if (
        a.status !== 'CANCELLED' &&
        a.specialistId === specialistId &&
        a.date === date &&
        a.startTime === startTime
      ) {
        return true;
      }
    }
    return false;
  };

  const server: Server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    const authHeader = req.headers.authorization;
    const token =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : '';

    if (!validKeys.has(token)) {
      sendJson(res, 401, { error: 'Unauthorized mock clinic API key' });
      return;
    }

    try {
      if (method === 'GET' && pathname === '/v1/health') {
        sendJson(res, 200, {
          status: 'ok',
          clinicName,
          isSimulated: true,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (method === 'GET' && pathname === '/v1/services') {
        const category = urlObj.searchParams.get('category')?.toLowerCase();
        const filtered = category
          ? DEFAULT_SERVICES.filter((s) => s.category.toLowerCase().includes(category))
          : DEFAULT_SERVICES;

        sendJson(res, 200, {
          clinicName,
          currency: 'NGN',
          services: filtered,
          specialists: DEFAULT_SPECIALISTS.map((d) => ({
            specialistId: d.specialistId,
            name: d.name,
            specialty: d.specialty,
          })),
          insuranceAccepted: ACCEPTED_HMOS,
          retrievedAt: new Date().toISOString(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/slots/search') {
        const body = (await readJsonBody(req)) as {
          date?: string;
          serviceId?: string;
          specialistId?: string;
        };
        const date = body.date ?? new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        const svc = body.serviceId
          ? DEFAULT_SERVICES.find((s) => s.serviceId === body.serviceId)
          : undefined;
        const duration = svc?.durationMinutes ?? 45;

        const matchingDoctors = DEFAULT_SPECIALISTS.filter((d) => {
          if (body.specialistId && d.specialistId !== body.specialistId) return false;
          if (svc && !svc.specialistIds.includes(d.specialistId)) return false;
          return true;
        });

        const slots = matchingDoctors.flatMap((doc) =>
          doc.dailyStartTimes.map((startTime) => ({
            slotId: `${doc.specialistId}:${date}:${startTime}`,
            startTime,
            endTime: addMinutes(startTime, duration),
            specialistId: doc.specialistId,
            specialistName: doc.name,
            specialty: doc.specialty,
            available: !isSlotBooked(doc.specialistId, date, startTime),
          })),
        );

        sendJson(res, 200, {
          date,
          timezone: 'Africa/Lagos',
          slots: slots.filter((s) => s.available),
          retrievedAt: new Date().toISOString(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/appointments') {
        const parsed = bookBodySchema.safeParse(await readJsonBody(req));
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid appointment payload', issues: parsed.error.issues });
          return;
        }
        const input = parsed.data;
        const svc = DEFAULT_SERVICES.find((s) => s.serviceId === input.serviceId);
        if (!svc) {
          sendJson(res, 404, { error: `Unknown dental service: ${input.serviceId}` });
          return;
        }
        const specialist =
          DEFAULT_SPECIALISTS.find((d) => d.specialistId === input.specialistId) ??
          DEFAULT_SPECIALISTS.find((d) => svc.specialistIds.includes(d.specialistId)) ??
          DEFAULT_SPECIALISTS[0]!;

        if (isSlotBooked(specialist.specialistId, input.date, input.startTime)) {
          sendJson(res, 409, {
            error: `${specialist.name} is already booked at ${input.startTime} on ${input.date}`,
          });
          return;
        }

        sequence += 1;
        const confirmationNumber = `SMI-2026-${sequence}`;
        const appt: MockClinicAppointment = {
          appointmentId: randomUUID(),
          confirmationNumber,
          status: 'CONFIRMED',
          serviceId: svc.serviceId,
          serviceName: svc.name,
          specialistId: specialist.specialistId,
          specialistName: specialist.name,
          date: input.date,
          startTime: input.startTime,
          endTime: addMinutes(input.startTime, svc.durationMinutes),
          priceMinorUnits: svc.priceMinorUnits,
          currency: svc.currency,
          patient: input.patient,
          hmoProvider: input.hmoProvider,
          notes: input.notes,
          createdAt: new Date().toISOString(),
        };
        appointments.set(confirmationNumber, appt);
        sendJson(res, 201, appt);
        return;
      }

      const getMatch = pathname.match(/^\/v1\/appointments\/([^/]+)$/);
      if (method === 'GET' && getMatch) {
        const code = decodeURIComponent(getMatch[1]!);
        const found = appointments.get(code);
        if (!found) {
          sendJson(res, 404, { error: `Appointment ${code} not found` });
          return;
        }
        sendJson(res, 200, found);
        return;
      }

      const cancelMatch = pathname.match(/^\/v1\/appointments\/([^/]+)\/cancel$/);
      if (method === 'POST' && cancelMatch) {
        const code = decodeURIComponent(cancelMatch[1]!);
        const found = appointments.get(code);
        if (!found) {
          sendJson(res, 404, { error: `Appointment ${code} not found` });
          return;
        }
        found.status = 'CANCELLED';
        sendJson(res, 200, {
          confirmationNumber: found.confirmationNumber,
          status: 'CANCELLED',
          cancelledAt: new Date().toISOString(),
        });
        return;
      }

      sendJson(res, 404, { error: `Unknown mock clinic route: ${method} ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal clinic server error' });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
