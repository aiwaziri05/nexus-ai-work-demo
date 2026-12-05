import { startMockPmsServer } from './index.js';

const port = Number(process.env.MOCK_PMS_PORT ?? 4010);
const apiKey = process.env.MOCK_PMS_API_KEY ?? 'mock-pms-dev-key';

const handle = await startMockPmsServer({
  port,
  validApiKeys: [apiKey],
  propertyName: 'Lagoon Grand Hotel & Spa Lagos',
  seedDemoBookings: true,
});

console.log(`[SIMULATED MOCK-PMS] Listening on ${handle.url} (NOT a real production PMS)`);

process.on('SIGINT', async () => {
  await handle.close();
  process.exit(0);
});
