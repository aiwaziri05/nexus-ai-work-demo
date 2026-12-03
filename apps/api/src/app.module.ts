import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { CorrelationIdMiddleware } from './common/correlation-id.js';
import { NormalizedExceptionFilter } from './common/normalized-exception.filter.js';
import { envSchema } from './config/env.schema.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CallsModule } from './modules/calls/calls.module.js';
import { CredentialsModule } from './modules/credentials/credentials.module.js';
import { DatabaseModule } from './modules/database/database.module.js';
import { GatewayModule } from './modules/gateway/gateway.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { IntegrationsModule } from './modules/integrations/integrations.module.js';
import { OrchestrationModule } from './modules/orchestration/orchestration.module.js';
import { TenantsModule } from './modules/tenants/tenants.module.js';
import { UsageModule } from './modules/usage/usage.module.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ObserveModule.forRoot({
      enabled: process.env.NODE_ENV === 'production' && Boolean(process.env.OBSERVE_APP_KEY),
      appKey: process.env.OBSERVE_APP_KEY ?? '',
      appSecret: process.env.OBSERVE_APP_SECRET ?? '',
      serviceId: 'nexus-core-api',
      http: { ignore: ['/health/live', '/health/ready'] },
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../../.env', '.env'],
      validate: (raw) => envSchema.parse(raw),
    }),
    ThrottlerModule.forRoot({
      throttlers: [
        {
          ttl: 60_000,
          limit: process.env.NODE_ENV === 'test' ? 10_000 : 120,
        },
      ],
    }),
    DatabaseModule,
    AuthModule,
    HealthModule,
    TenantsModule,
    CredentialsModule,
    AuditModule,
    IntegrationsModule,
    GatewayModule,
    WebhooksModule,
    OrchestrationModule,
    UsageModule,
    CallsModule,
    AdminModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: NormalizedExceptionFilter,
    },
    ThrottlerGuard,
    {
      provide: APP_GUARD,
      useExisting: ThrottlerGuard,
    },
  ],
})
export class AppModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationIdMiddleware).forRoutes('*path');
  }
}
