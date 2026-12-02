import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export type PrincipalRole =
  | 'SUPER_ADMIN'
  | 'FDE_ENGINEER'
  | 'OPS_SUPPORT'
  | 'FINANCE_VIEWER'
  | 'TENANT_SERVICE'
  | 'TENANT_OPERATOR';

export interface AuthPrincipal {
  subject: string;
  role: PrincipalRole;
  /** Present for tenant-scoped service/operator tokens; undefined for platform-wide admin keys */
  tenantId?: string;
  authScheme: 'api_key' | 'bearer_jwt';
}

export const IS_PUBLIC_KEY = 'nexus:is_public';
export const ROLES_KEY = 'nexus:roles';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const Roles = (...roles: PrincipalRole[]) => SetMetadata(ROLES_KEY, roles);

export interface AuthenticatedRequest extends Request {
  principal?: AuthPrincipal;
  rawBody?: Buffer;
}

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthPrincipal => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal) {
      throw new Error('Principal missing on authenticated request');
    }
    return req.principal;
  },
);
