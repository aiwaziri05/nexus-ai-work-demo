import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { WebhookQueueService } from './webhook-queue.service.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

@Module({
  imports: [AuditModule, CredentialsModule, IntegrationsModule],
  controllers: [WebhooksController],
  providers: [WebhookQueueService, WebhooksService],
  exports: [WebhooksService, WebhookQueueService],
})
export class WebhooksModule {}
