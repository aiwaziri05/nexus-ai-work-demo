import { Module } from '@nestjs/common';
import { CredentialsModule } from '../credentials/credentials.module.js';
import { UsageModule } from '../usage/usage.module.js';
import { CallsController, TelephonyDispatchController } from './calls.controller.js';
import { CallsService } from './calls.service.js';
import {
  LiveKitSipTransferAdapter,
  SIP_TRANSFER_PROVIDER,
} from './sip-transfer.provider.js';

@Module({
  imports: [CredentialsModule, UsageModule],
  controllers: [CallsController, TelephonyDispatchController],
  providers: [
    LiveKitSipTransferAdapter,
    {
      provide: SIP_TRANSFER_PROVIDER,
      useExisting: LiveKitSipTransferAdapter,
    },
    CallsService,
  ],
  exports: [CallsService],
})
export class CallsModule {}
