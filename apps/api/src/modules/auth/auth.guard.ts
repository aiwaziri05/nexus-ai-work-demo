import { timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  IS_PUBLIC_KEY,
  ROLES_KEY,
  type AuthPrincipal,
  type AuthenticatedRequest,
  type PrincipalRole,
} from './auth.types.js';
import { TokenService } from './token.service.js';

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly adminApiKey: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly tokenService: TokenService,
  ) {
    this.adminApiKey = this.config.get<string>('ADMIN_API_KEY') ?? '';
  }

  public canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const principal = this.authenticateRequest(req);
    req.principal = principal;

    const requiredRoles = this.reflector.getAllAndOverride<PrincipalRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(principal.role)) {
      throw new ForbiddenException('Insufficient permissions for this operation');
    }

    // Strict multi-tenant route parameter enforcement
    const paramTenantId = req.params?.tenantId;
    if (
      typeof paramTenantId === 'string' &&
      principal.tenantId !== undefined &&
      principal.tenantId !== paramTenantId
    ) {
      throw new ForbiddenException('Cross-tenant access denied');
    }

    return true;
  }

  private authenticateRequest(req: AuthenticatedRequest): AuthPrincipal {
    const apiKey = req.header('x-api-key');
    if (apiKey) {
      if (this.adminApiKey && safeStringEqual(apiKey, this.adminApiKey)) {
        return {
          subject: 'internal-admin-key',
          role: 'SUPER_ADMIN',
          authScheme: 'api_key',
        };
      }
      throw new UnauthorizedException('Invalid API key');
    }

    const authHeader = req.header('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      return this.tokenService.verifyBearerToken(token);
    }

    throw new UnauthorizedException('Authentication credentials required');
  }
}
