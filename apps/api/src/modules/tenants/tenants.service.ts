import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { CreateTenantInput } from '@nexus/contracts';
import { Prisma } from '@nexus/database';
import { DatabaseService } from '../database/database.service.js';

export interface TenantView {
  id: string;
  slug: string;
  name: string;
  industry: string;
  timezone: string;
  status: string;
  retentionPolicy: unknown;
  createdAt: string;
}

@Injectable()
export class TenantsService {
  constructor(private readonly db: DatabaseService) {}

  public async create(input: CreateTenantInput): Promise<TenantView> {
    try {
      const tenant = await this.db.runAsSystem((prisma) =>
        prisma.tenant.create({
          data: {
            id: randomUUID(),
            slug: input.slug,
            name: input.name,
            industry: input.industry,
            timezone: input.timezone,
            retentionPolicy: (input.retentionPolicy ?? {
              transcriptTtlDays: 30,
              auditRetentionDays: 365,
            }) as Prisma.InputJsonValue,
          },
        }),
      );
      return this.toView(tenant);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(`Tenant slug "${input.slug}" already exists`);
      }
      throw err;
    }
  }

  public async list(): Promise<TenantView[]> {
    const tenants = await this.db.runAsSystem((prisma) =>
      prisma.tenant.findMany({ orderBy: { createdAt: 'desc' } }),
    );
    return tenants.map((t) => this.toView(t));
  }

  public async findById(tenantId: string): Promise<TenantView> {
    const tenant = await this.db.runAsSystem((prisma) =>
      prisma.tenant.findUnique({ where: { id: tenantId } }),
    );
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    return this.toView(tenant);
  }

  private toView(tenant: {
    id: string;
    slug: string;
    name: string;
    industry: string;
    timezone: string;
    status: string;
    retentionPolicy: unknown;
    createdAt: Date;
  }): TenantView {
    return {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      industry: tenant.industry,
      timezone: tenant.timezone,
      status: tenant.status,
      retentionPolicy: tenant.retentionPolicy,
      createdAt: tenant.createdAt.toISOString(),
    };
  }
}
