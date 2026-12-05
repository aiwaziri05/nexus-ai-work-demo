import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootEnvPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const API_URL = (process.env.CORE_API_URL?.trim() || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_KEY =
  process.env.ADMIN_API_KEY?.trim() || 'dev-admin-api-key-change-me-32-bytes-minimum';
const MOCK_PMS_URL = process.env.MOCK_PMS_URL?.trim() || 'http://127.0.0.1:4010';
const MOCK_PMS_KEY = process.env.MOCK_PMS_API_KEY?.trim() || 'mock-pms-dev-key';
const MOCK_CLINIC_URL = process.env.MOCK_CLINIC_URL?.trim() || 'http://127.0.0.1:4020';
const MOCK_CLINIC_KEY = process.env.MOCK_CLINIC_API_KEY?.trim() || 'mock-clinic-dev-key';
const GEMINI_MODEL = 'gemini-3.5-flash';

const activeArg = process.argv.find((a) => a.startsWith('--active='));
const activeChoice = (activeArg ? activeArg.split('=')[1] : 'hotel')?.toLowerCase();
const didArg = process.argv.find((a) => a.startsWith('--did='));
const explicitDid = didArg ? didArg.split('=')[1]?.trim() : process.env.SIP_DEMO_DID?.trim();

async function api(method, path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ADMIN_KEY,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

async function ensureTenant({ slug, name, industry, timezone }) {
  const tenants = await api('GET', '/v1/tenants');
  let found = Array.isArray(tenants) ? tenants.find((t) => t.slug === slug) : undefined;
  if (!found) {
    found = await api('POST', '/v1/tenants', { slug, name, industry, timezone });
    console.log(`✓ Created tenant: ${found.name} (${found.id})`);
  } else {
    console.log(`✓ Reusing tenant: ${found.name} (${found.id})`);
  }
  return found;
}

async function ensureIntegration({
  tenantId,
  domain,
  vendorKey,
  baseUrl,
  apiKey,
  enabledCapabilities,
  readOnlyMode,
}) {
  const list = await api('GET', `/v1/tenants/${tenantId}/integrations`);
  let existing = Array.isArray(list)
    ? list.find((i) => i.domain === domain && i.vendorKey === vendorKey)
    : undefined;

  if (!existing) {
    existing = await api('POST', `/v1/tenants/${tenantId}/integrations`, {
      domain,
      vendorKey,
      readOnlyMode,
      enabledCapabilities,
      vendorConfig: { baseUrl },
    });
    console.log(`  ✓ Attached ${domain}/${vendorKey} -> ${baseUrl}`);
  } else {
    existing = await api('PATCH', `/v1/tenants/${tenantId}/integrations/${existing.id}`, {
      readOnlyMode,
      enabledCapabilities,
      vendorConfig: { baseUrl },
    });
    console.log(`  ✓ Updated ${domain}/${vendorKey} permissions (readOnlyMode=${readOnlyMode})`);
  }

  await api('POST', `/v1/tenants/${tenantId}/integrations/${existing.id}/credentials`, {
    authType: 'API_KEY',
    payload: { apiKey },
  });
  console.log(`  ✓ Vaulted write-only credentials for ${vendorKey}`);
  return existing;
}

async function ensureAgent(tenantId, payload) {
  const agents = await api('GET', `/v1/tenants/${tenantId}/agents`);
  const existing = Array.isArray(agents) && agents.length > 0 ? agents[0] : undefined;
  if (!existing) {
    const created = await api('POST', `/v1/tenants/${tenantId}/agents`, payload);
    console.log(`  ✓ Created AI Voice Agent: ${created.name} (voice=${created.murfVoiceId})`);
    return created;
  }
  const updated = await api('PATCH', `/v1/tenants/${tenantId}/agents/${existing.id}`, {
    llmProvider: payload.llmProvider,
    llmModel: payload.llmModel,
    murfVoiceId: payload.murfVoiceId,
    murfSttModel: payload.murfSttModel,
    systemPrompt: payload.systemPrompt,
    greetingText: payload.greetingText,
    consentDisclosure: payload.consentDisclosure,
    escalationPhone: payload.escalationPhone,
    allowedTools: payload.allowedTools,
  });
  console.log(`  ✓ Updated AI Voice Agent: ${updated.name} (voice=${updated.murfVoiceId})`);
  return updated;
}

async function main() {
  console.log(`\nChecking Core API at ${API_URL} ...`);
  const health = await fetch(`${API_URL}/health/live`).catch(() => null);
  if (!health || !health.ok) {
    console.error(`\n[ERROR] Core API is not reachable at ${API_URL}. Start it first: pnpm dev:api\n`);
    process.exit(1);
  }

  // 1. DEMO COMPANY #1: Lagoon Grand Hotel & Spa Lagos (Rich Simulated Hotel PMS on :4010)
  console.log('\n--- Seeding Company 1: Lagoon Grand Hotel & Spa Lagos ---');
  const hotelTenant = await ensureTenant({
    slug: 'lagoon-grand-hotel-lagos',
    name: 'Lagoon Grand Hotel & Spa Lagos',
    industry: 'HOTEL',
    timezone: 'Africa/Lagos',
  });

  await ensureIntegration({
    tenantId: hotelTenant.id,
    domain: 'hotel',
    vendorKey: 'mock-hotel',
    baseUrl: MOCK_PMS_URL,
    apiKey: MOCK_PMS_KEY,
    readOnlyMode: false,
    enabledCapabilities: [
      'hotel.checkAvailability',
      'hotel.getRoomRates',
      'hotel.getReservation',
      'hotel.createReservation',
    ],
  });

  await ensureAgent(hotelTenant.id, {
    name: 'Lagoon Grand Concierge (Judith)',
    llmProvider: 'gemini',
    llmModel: GEMINI_MODEL,
    temperature: 0.2,
    murfVoiceId: 'Judith',
    murfSttModel: 'finch_global_1.0',
    consentDisclosure: 'Hello, you are speaking with Lagoon Grand Hotel AI concierge.',
    greetingText:
      'Welcome to Lagoon Grand Hotel and Spa in Victoria Island, Lagos! How may I help you with rooms, rates, facilities, or a reservation today?',
    escalationPhone: '+2348001234567',
    allowedTools: [
      'hotel_check_availability',
      'hotel_get_room_rates',
      'hotel_get_reservation',
      'hotel_create_reservation',
      'request_human_handoff',
    ],
    systemPrompt: `You are Judith, the warm, professional AI receptionist for Lagoon Grand Hotel & Spa, Victoria Island, Lagos.
HOTEL FACILITIES & SERVICES (Verified Property Info):
- Check-in: 3:00 PM | Check-out: 11:00 AM (Late checkout up to 2:00 PM complimentary for Suites).
- Facilities: Infinity rooftop pool (6 AM - 10 PM), Lagoon Serenity Spa (deep tissue & aromatherapy massages from NGN 45,000), 24-hour TechnoGym fitness center, Zuma View Rooftop Restaurant & Bar, and 3 executive conference halls (20 to 250 guests, packages from NGN 350,000/day).
- Airport Transfer: Murtala Muhammed International Airport (LOS) private SUV pickup is NGN 45,000 each way (complimentary for Executive Suite and Presidential Penthouse guests).
- Breakfast: Full Nigerian & continental buffet served 6:30 AM - 10:30 AM (included in Deluxe King and all Suites; NGN 18,000/person for Standard Queen).
- For general room types and base nightly rates already present in your VERIFIED LIVE HOTEL ROOM & RATE CATALOG, answer immediately without calling a tool. Use hotel_check_availability for specific stay dates, and hotel_get_reservation when looking up codes like LAG-2026-1001.
- When a guest wants to book a room, collect check-in date, check-out date, number of adults, room category, full name, and email, then call hotel_create_reservation and ask for explicit confirmation.`,
  });

  await api('PUT', `/admin/v1/tenants/${hotelTenant.id}/subscription`, {
    planCode: 'STARTER',
    status: 'ACTIVE',
    monthlyFeeUsdCents: 29_900,
    monthlyMinuteQuota: 1_500,
  });

  // 2. DEMO COMPANY #2: Victoria Island Smile & Dental Clinic (Full Dental Clinic EMR on :4020)
  console.log('\n--- Seeding Company 2: Victoria Island Smile & Dental Clinic ---');
  const clinicTenant = await ensureTenant({
    slug: 'vi-dental-clinic',
    name: 'Victoria Island Smile & Dental Clinic',
    industry: 'CLINIC',
    timezone: 'Africa/Lagos',
  });

  await ensureIntegration({
    tenantId: clinicTenant.id,
    domain: 'clinic',
    vendorKey: 'mock-clinic',
    baseUrl: MOCK_CLINIC_URL,
    apiKey: MOCK_CLINIC_KEY,
    readOnlyMode: false,
    enabledCapabilities: [
      'clinic.listServices',
      'clinic.checkAppointmentSlots',
      'clinic.getAppointment',
      'clinic.bookAppointment',
      'clinic.cancelAppointment',
    ],
  });

  await ensureAgent(clinicTenant.id, {
    name: 'VI Smile Dental Receptionist (Judith)',
    llmProvider: 'gemini',
    llmModel: GEMINI_MODEL,
    temperature: 0.2,
    murfVoiceId: 'Judith',
    murfSttModel: 'finch_global_1.0',
    consentDisclosure: 'Hello, you are speaking with Victoria Island Smile Dental Clinic AI assistant.',
    greetingText:
      'Welcome to Victoria Island Smile and Dental Clinic! How can I help you with dental treatments, pricing, HMO coverage, or booking an appointment today?',
    escalationPhone: '+2348009876543',
    allowedTools: [
      'clinic_list_services',
      'clinic_check_appointment_slots',
      'clinic_get_appointment',
      'clinic_book_appointment',
      'clinic_cancel_appointment',
      'request_human_handoff',
    ],
    systemPrompt: `You are Judith, the calm, caring AI dental receptionist for Victoria Island Smile & Dental Clinic, 14 Adeola Odeku Street, Victoria Island, Lagos.
CLINIC HOURS & POLICIES (Verified Clinic Info):
- Hours: Monday to Friday 8:30 AM - 6:00 PM, Saturday 9:00 AM - 4:00 PM, Closed Sundays (same-day emergency slots reserved daily).
- For general treatments, prices, durations, dentists, and accepted HMOs (AXA Mansard, Hygeia, Reliance, Leadway, Avon) already present in your VERIFIED LIVE DENTAL CLINIC CATALOG, answer immediately without calling a tool; otherwise call clinic_list_services.
- Always use clinic_check_appointment_slots before offering times, and clinic_get_appointment for lookup codes like SMI-2026-2001.
- Never give medical diagnoses or prescribe medication; for severe bleeding, facial swelling, or trauma, immediately offer human transfer via request_human_handoff.
- When booking via clinic_book_appointment, collect service, preferred date & time, patient full name, phone number, and optional HMO, then confirm clearly before finalizing.`,
  });

  await api('PUT', `/admin/v1/tenants/${clinicTenant.id}/subscription`, {
    planCode: 'GROWTH',
    status: 'ACTIVE',
    monthlyFeeUsdCents: 79_900,
    monthlyMinuteQuota: 5_000,
  });

  // 3. Also upgrade existing live Mews Demo tenant's allowedTools if present so writes work there too!
  const allTenants = await api('GET', '/v1/tenants');
  const mewsTenant = Array.isArray(allTenants)
    ? allTenants.find((t) => t.slug === 'lagoon-grand-demo')
    : undefined;
  if (mewsTenant) {
    const mewsAgents = await api('GET', `/v1/tenants/${mewsTenant.id}/agents`);
    if (Array.isArray(mewsAgents) && mewsAgents[0]) {
      await api('PATCH', `/v1/tenants/${mewsTenant.id}/agents/${mewsAgents[0].id}`, {
        llmModel: GEMINI_MODEL,
        murfVoiceId: 'Judith',
        allowedTools: [
          'hotel_check_availability',
          'hotel_get_room_rates',
          'hotel_get_reservation',
          'hotel_create_reservation',
          'hotel_cancel_reservation',
          'request_human_handoff',
        ],
      });
      console.log(`\n✓ Also upgraded existing Live Mews Demo agent (${mewsTenant.name}) to Judith + write tools`);
    }
  }

  // 4. Write active tenant token into .env.voice-demo
  const targetTenant =
    activeChoice === 'clinic'
      ? clinicTenant
      : activeChoice === 'mews' && mewsTenant
        ? mewsTenant
        : hotelTenant;

  const tokenRes = await api('POST', `/v1/tenants/${targetTenant.id}/tokens`, {
    role: 'TENANT_SERVICE',
    subject: `voice-worker-${targetTenant.slug}`,
    ttlSeconds: 3600,
  });

  // 5. Reassign demo SIP DID (explicit --did=+... or any existing demo DID) to the active tenant
  let routedDid = explicitDid
    ? /^\d{7,15}$/.test(explicitDid)
      ? `+${explicitDid}`
      : explicitDid
    : undefined;
  let existingEscalationPhone = '+2348001234567';

  if (!routedDid) {
    for (const t of [hotelTenant, clinicTenant, ...(mewsTenant ? [mewsTenant] : [])]) {
      const routes = await api('GET', `/v1/tenants/${t.id}/sip-routes`).catch(() => []);
      if (Array.isArray(routes) && routes[0]?.didNumber) {
        routedDid = routes[0].didNumber;
        if (routes[0].escalationPhone) {
          existingEscalationPhone = routes[0].escalationPhone;
        }
        break;
      }
    }
  }

  if (routedDid) {
    await api('PUT', `/v1/tenants/${targetTenant.id}/sip-routes`, {
      didNumber: routedDid,
      transferMode: 'SIP_REFER',
      escalationPhone: existingEscalationPhone,
      recordingConsentRequired: true,
    });
    console.log(`\n✓ Routed inbound SIP DID ${routedDid} -> ${targetTenant.name}`);
  }

  const demoEnvPath = resolve(import.meta.dirname, '..', '.env.voice-demo');
  writeFileSync(
    demoEnvPath,
    `DEFAULT_TENANT_ID=${targetTenant.id}\nCORE_API_KEY=${ADMIN_KEY}\nCORE_API_TOKEN=${tokenRes.accessToken}\n`,
    'utf8',
  );

  console.log('\n====================================================================');
  console.log(` ACTIVE VOICE AGENT SET TO: ${targetTenant.name}`);
  console.log('====================================================================');
  console.log(' Switch anytime:');
  console.log('   pnpm dev:seed-full-demo -- --active=hotel   (Lagoon Grand Hotel :4010)');
  console.log('   pnpm dev:seed-full-demo -- --active=clinic  (VI Dental Clinic   :4020)');
  if (mewsTenant) {
    console.log('   pnpm dev:seed-full-demo -- --active=mews    (Live Mews Demo PMS)');
  }
  console.log('\n Pre-seeded demo lookup codes:');
  console.log('   Hotel bookings:  LAG-2026-1001 (Amina Bello), LAG-2026-1002 (Chukwudi Okafor)');
  console.log('   Clinic bookings: SMI-2026-2001 (Funke Adeola), SMI-2026-2002 (Ibrahim Musa)');
  console.log('====================================================================\n');
}

main().catch((err) => {
  console.error('\n[SEED FAILED]', err instanceof Error ? err.message : err);
  process.exit(1);
});
