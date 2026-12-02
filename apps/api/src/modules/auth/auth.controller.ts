import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  issueTenantTokenSchema,
  uuidSchema,
  type IssueTenantTokenInput,
} from '@nexus/contracts';
import { Roles } from './auth.types.js';
import { TokenService } from './token.service.js';

@Controller('v1/tenants/:tenantId/tokens')
export class AuthController {
  constructor(private readonly tokenService: TokenService) {}

  @Post()
  @HttpCode(200)
  @Roles('SUPER_ADMIN', 'FDE_ENGINEER')
  public issueToken(
    @Param('tenantId', { schema: uuidSchema }) tenantId: string,
    @Body({ schema: issueTenantTokenSchema }) body: IssueTenantTokenInput,
  ) {
    return this.tokenService.issueTenantToken({
      tenantId,
      role: body.role,
      subject: body.subject,
      ttlSeconds: body.ttlSeconds,
    });
  }
}
