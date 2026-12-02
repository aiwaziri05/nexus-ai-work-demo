import { Module } from '@nestjs/common';
import { CredentialVaultService } from './credential-vault.service.js';
import { CredentialsController } from './credentials.controller.js';
import { KMS_PROVIDER, LocalDevKmsProvider } from './kms.provider.js';

@Module({
  controllers: [CredentialsController],
  providers: [
    LocalDevKmsProvider,
    {
      provide: KMS_PROVIDER,
      useExisting: LocalDevKmsProvider,
    },
    CredentialVaultService,
  ],
  exports: [CredentialVaultService],
})
export class CredentialsModule {}
