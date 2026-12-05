import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MewsHotelAdapter } from '@nexus/adapter-mews';
import { MockClinicAdapter } from '@nexus/adapter-mock-clinic';
import { MockHotelAdapter } from '@nexus/adapter-mock-hotel';
import {
  IntegrationError,
  type ClinicOperations,
  type DomainCategory,
  type HotelOperations,
  type IntegrationAdapter,
} from '@nexus/contracts';

@Injectable()
export class AdapterRegistryService {
  private readonly adapters = new Map<string, IntegrationAdapter>();
  private readonly allowSimulated: boolean;
  private readonly isProduction: boolean;

  constructor(config: ConfigService) {
    this.isProduction = config.get<string>('NODE_ENV') === 'production';
    this.allowSimulated = Boolean(config.get<boolean>('ALLOW_SIMULATED_ADAPTERS'));

    // Phase 1 simulated harness adapter (`isSimulated: true`)
    this.register(new MockHotelAdapter());
    // Phase 2 first real production-track vendor adapter (`isSimulated: false`)
    this.register(new MewsHotelAdapter());
    // Multi-industry Dental Clinic simulated EMR adapter (`isSimulated: true`)
    this.register(new MockClinicAdapter());
  }

  public register(adapter: IntegrationAdapter): void {
    const key = `${adapter.domain}:${adapter.vendorKey}`;
    this.adapters.set(key, adapter);
  }

  public resolve(domain: string, vendorKey: string): IntegrationAdapter {
    const key = `${domain}:${vendorKey}`;
    const adapter = this.adapters.get(key);
    if (!adapter) {
      throw new IntegrationError({
        code: 'CAPABILITY_NOT_SUPPORTED',
        message: `No integration adapter registered for ${domain}/${vendorKey}`,
        retryable: false,
      });
    }

    if (adapter.isSimulated && this.isProduction && !this.allowSimulated) {
      throw new IntegrationError({
        code: 'PERMISSION_DENIED',
        message: 'Simulated adapters are disabled in production environment',
        retryable: false,
      });
    }

    return adapter;
  }

  public resolveHotel(vendorKey: string): HotelOperations {
    const adapter = this.resolve('hotel', vendorKey);
    if (adapter.domain !== 'hotel') {
      throw new IntegrationError({
        code: 'CAPABILITY_NOT_SUPPORTED',
        message: `Adapter ${vendorKey} does not implement hotel domain operations`,
        retryable: false,
      });
    }
    return adapter as HotelOperations;
  }

  public resolveClinic(vendorKey: string): ClinicOperations {
    const adapter = this.resolve('clinic', vendorKey);
    if (adapter.domain !== 'clinic') {
      throw new IntegrationError({
        code: 'CAPABILITY_NOT_SUPPORTED',
        message: `Adapter ${vendorKey} does not implement clinic domain operations`,
        retryable: false,
      });
    }
    return adapter as ClinicOperations;
  }

  public listRegistered(): Array<{
    domain: DomainCategory;
    vendorKey: string;
    isSimulated: boolean;
    apiVersion: string;
    capabilities: ReturnType<IntegrationAdapter['getCapabilities']>;
  }> {
    return Array.from(this.adapters.values()).map((a) => ({
      domain: a.domain,
      vendorKey: a.vendorKey,
      isSimulated: a.isSimulated,
      apiVersion: a.apiVersion,
      capabilities: a.getCapabilities(),
    }));
  }
}
