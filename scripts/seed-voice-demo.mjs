import { createHmac } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootEnvPath = resolve(import.meta.dirname, '..', '.env');
if (existsSync(rootEnvPath)) {
  process.loadEnvFile(rootEnvPath);
}

const API_URL = (process.env.CORE_API_URL?.trim() || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_KEY =
  process.env.ADMIN_API_KEY?.trim() || 'dev-admin-api-key-change-me-32-bytes-minimum';
const MEWS_CLIENT_TOKEN =
  process.env.MEWS_DEMO_CLIENT_TOKEN?.trim() ||
  'E0D439EE522F44368DC78E1BFB03710C-D24FB11DBE31D4621C4817E028D9E1D';
const MEWS_ACCESS_TOKEN =
  process.env.MEWS_DEMO_ACCESS_TOKEN?.trim() ||
  'C66EF7B239D24632943D115EDE9CB810-EA00F8FD8294692C940F6B5A8F9453D';
const GEMINI_MODEL = 'gemini-3-flash-preview';
const LIVEKIT_URL = process.env.LIVEKIT_URL?.trim() || '';
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY?.trim() || '';
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET?.trim() || '';

function base64Url(input) {
  return Buffer.from(typeof input === 'string' ? input : JSON.stringify(input))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function mintLiveKitParticipantToken({ apiKey, apiSecret, roomName, identity, name, metadata }) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url({ alg: 'HS256', typ: 'JWT' });
  const payload = base64Url({
    iss: apiKey,
    sub: identity,
    name,
    nbf: now,
    exp: now + 3600,
    metadata: JSON.stringify(metadata),
    video: {
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    },
  });
  const sig = createHmac('sha256', apiSecret)
    .update(`${header}.${payload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${header}.${payload}.${sig}`;
}

async function api(method, path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ADMIN_KEY,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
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

async function main() {
  console.log(`\nChecking Core API at ${API_URL} ...`);
  const health = await fetch(`${API_URL}/health/live`).catch(() => null);
  if (!health || !health.ok) {
    console.error(`\n[ERROR] Core API is not reachable at ${API_URL}.`);
    console.error(`Start it first in WSL Terminal 1:\n  cd ~/nexus-ai-work-demo && pnpm dev:api\n`);
    process.exit(1);
  }

  // 1. Find or create demo hotel tenant
  const tenants = await api('GET', '/v1/tenants');
  let tenant = Array.isArray(tenants)
    ? tenants.find((t) => t.slug === 'lagoon-grand-demo')
    : undefined;

  if (!tenant) {
    tenant = await api('POST', '/v1/tenants', {
      slug: 'lagoon-grand-demo',
      name: 'Lagoon Grand Hotel (Live Mews Demo)',
      industry: 'HOTEL',
      timezone: 'Europe/Budapest',
    });
    console.log(`✓ Created tenant: ${tenant.name} (${tenant.id})`);
  } else {
    console.log(`✓ Reusing tenant: ${tenant.name} (${tenant.id})`);
  }

  // 2. Find or create Live Mews Demo integration
  const integrations = await api('GET', `/v1/tenants/${tenant.id}/integrations`);
  let integration = Array.isArray(integrations)
    ? integrations.find((i) => i.vendorKey === 'mews')
    : undefined;

  if (!integration) {
    integration = await api('POST', `/v1/tenants/${tenant.id}/integrations`, {
      domain: 'hotel',
      vendorKey: 'mews',
      readOnlyMode: true,
      vendorConfig: { baseUrl: 'https://api.mews-demo.com' },
    });
    await api('POST', `/v1/tenants/${tenant.id}/integrations/${integration.id}/credentials`, {
      authType: 'CLIENT_ACCESS_TOKENS',
      payload: {
        clientToken: MEWS_CLIENT_TOKEN,
        accessToken: MEWS_ACCESS_TOKEN,
      },
    });
    console.log(`✓ Connected LIVE Mews Demo PMS (${integration.id})`);
  } else {
    console.log(`✓ Reusing LIVE Mews Demo PMS (${integration.id})`);
  }

  // 3. Find or create Google Gemini + Murf Voice AgentConfig
  const agents = await api('GET', `/v1/tenants/${tenant.id}/agents`);
  let agent = Array.isArray(agents) && agents.length > 0 ? agents[0] : undefined;

  if (!agent) {
    agent = await api('POST', `/v1/tenants/${tenant.id}/agents`, {
      name: 'Lagoon Grand AI Receptionist',
      llmProvider: 'gemini',
      llmModel: GEMINI_MODEL,
      temperature: 0.2,
      murfVoiceId: 'Judith',
      murfSttModel: 'finch_global_1.0',
      greetingText: 'Welcome to Lagoon Grand Hotel! How can I help you with rooms or rates today?',
      consentDisclosure: 'Hello, you are speaking with our AI hotel concierge.',
      escalationPhone: '+2348001234567',
    });
    console.log(`✓ Created Gemini + Murf voice agent (${agent.id}, voice: Judith, model: ${GEMINI_MODEL})`);
  } else {
    agent = await api('PATCH', `/v1/tenants/${tenant.id}/agents/${agent.id}`, {
      llmProvider: 'gemini',
      llmModel: GEMINI_MODEL,
      murfVoiceId: 'Judith',
      murfSttModel: 'finch_global_1.0',
    });
    console.log(`✓ Updated voice agent (${agent.id}, voice: Judith, model: ${GEMINI_MODEL})`);
  }

  // 4. Issue 1-hour tenant-scoped JWT for voice-worker and save to git-ignored .env.voice-demo
  const tokenRes = await api('POST', `/v1/tenants/${tenant.id}/tokens`, {
    role: 'TENANT_SERVICE',
    subject: 'voice-worker-live-demo',
    ttlSeconds: 3600,
  });

  const demoEnvPath = resolve(import.meta.dirname, '..', '.env.voice-demo');
  writeFileSync(
    demoEnvPath,
    `DEFAULT_TENANT_ID=${tenant.id}\nCORE_API_TOKEN=${tokenRes.accessToken}\n`,
    'utf8',
  );
  console.log(`✓ Saved DEFAULT_TENANT_ID and CORE_API_TOKEN to .env.voice-demo`);

  console.log('\n================================================================');
  console.log(' STEP 1 — Run this in WSL Terminal 2 to start the Voice Worker:');
  console.log('================================================================');
  console.log('pnpm dev:voice-worker');

  if (LIVEKIT_URL && LIVEKIT_API_KEY && LIVEKIT_API_SECRET) {
    const roomName = `nexus-hotel-demo-${Math.floor(Date.now() / 1000)}`;
    const lkToken = mintLiveKitParticipantToken({
      apiKey: LIVEKIT_API_KEY,
      apiSecret: LIVEKIT_API_SECRET,
      roomName,
      identity: 'caller-browser-1',
      name: 'Hotel Guest',
      metadata: { tenantId: tenant.id, channel: 'WEBRTC' },
    });

    console.log('\n================================================================');
    console.log(' STEP 2 — Connect in your Browser & Speak!');
    console.log('================================================================');
    console.log(' 1. Open: https://agents-playground.livekit.io');
    console.log(' 2. Click "Manual" (or Settings -> Manual connection)');
    console.log(` 3. LiveKit URL:   ${LIVEKIT_URL}`);
    console.log(` 4. Token:         ${lkToken}`);
    console.log(' 5. Click "Connect", allow Microphone access, and speak!');
    console.log('\n Try saying: "Hi, do you have any rooms available next weekend and what are the rates?"');
    console.log('================================================================\n');
  } else {
    console.log('\n[NOTE] Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET in .env to also mint a Playground room token.\n');
  }
}

main().catch((err) => {
  console.error('\n[SEED FAILED]', err instanceof Error ? err.message : err);
  process.exit(1);
});
