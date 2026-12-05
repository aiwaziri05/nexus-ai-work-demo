import { startMockClinicServer } from './index.js';

const port = Number(process.env.MOCK_CLINIC_PORT ?? 4020);
const apiKey = process.env.MOCK_CLINIC_API_KEY ?? 'mock-clinic-dev-key';

const handle = await startMockClinicServer({
  port,
  validApiKeys: [apiKey],
  clinicName: 'Victoria Island Smile & Dental Clinic',
  seedDemoAppointments: true,
});

console.log(`[SIMULATED MOCK-CLINIC EMR] Listening on ${handle.url} (NOT a real production EMR)`);

process.on('SIGINT', async () => {
  await handle.close();
  process.exit(0);
});
