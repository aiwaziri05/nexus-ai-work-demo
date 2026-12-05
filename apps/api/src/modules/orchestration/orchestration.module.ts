import { Module } from '@nestjs/common';
import { GatewayModule } from '../gateway/gateway.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { BusinessSnapshotCacheService } from './business-snapshot-cache.service.js';
import { GeminiLlmProvider } from './llm/gemini-llm.provider.js';
import { LlmRegistryService } from './llm/llm-registry.service.js';
import { MockLlmProvider } from './llm/mock-llm.provider.js';
import { OpenAiLlmProvider } from './llm/openai-llm.provider.js';
import { OrchestrationController } from './orchestration.controller.js';
import { OrchestrationService } from './orchestration.service.js';
import { ToolCatalogService } from './tool-catalog.service.js';

@Module({
  imports: [IntegrationsModule, GatewayModule],
  controllers: [OrchestrationController],
  providers: [
    BusinessSnapshotCacheService,
    GeminiLlmProvider,
    OpenAiLlmProvider,
    MockLlmProvider,
    LlmRegistryService,
    ToolCatalogService,
    OrchestrationService,
  ],
  exports: [OrchestrationService, ToolCatalogService, LlmRegistryService, BusinessSnapshotCacheService],
})
export class OrchestrationModule {}
