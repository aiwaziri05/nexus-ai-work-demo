import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';

export function configureApp(app: INestApplication): void {
  const allowedOrigins = (
    process.env.CONTROL_CENTER_ORIGIN ?? 'http://localhost:3001,http://127.0.0.1:3001'
  )
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'X-Correlation-Id'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableShutdownHooks();
}
