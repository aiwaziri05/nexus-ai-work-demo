import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService, type HealthIndicatorResult } from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/auth.types.js';
import { DatabaseService } from '../database/database.service.js';

@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: DatabaseService,
  ) {}

  @Get('live')
  @HealthCheck()
  public liveness() {
    return this.health.check([
      async (): Promise<HealthIndicatorResult> => ({
        process: { status: 'up' },
      }),
    ]);
  }

  @Get('ready')
  @HealthCheck()
  public readiness() {
    return this.health.check([
      async (): Promise<HealthIndicatorResult> => {
        await this.db.ping();
        return { database: { status: 'up' } };
      },
    ]);
  }
}
