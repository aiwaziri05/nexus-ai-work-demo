import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { AdapterRegistryService } from './adapter-registry.service.js';
import { IntegrationsController } from './integrations.controller.js';
import { IntegrationsService } from './integrations.service.js';

@Module({
  imports: [CredentialsModule, AuditModule],
  controllers: [IntegrationsController],
  providers: [AdapterRegistryService, IntegrationsService],
  exports: [AdapterRegistryService, IntegrationsService],
})
export class IntegrationsModule {}
