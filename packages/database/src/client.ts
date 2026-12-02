import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaPGlite } from 'pglite-prisma-adapter';
import { PrismaClient } from './generated/prisma/client.js';

export interface DatabaseClientOptions {
  databaseUrl: string;
  /** Automatically apply SQL migrations when using pglite:// URLs (defaults to true) */
  autoMigratePglite?: boolean;
}

export interface DatabaseHandle {
  prisma: PrismaClient;
  driver: 'pg' | 'pglite';
  pglite?: PGlite;
  pool?: pg.Pool;
  close(): Promise<void>;
}

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'prisma', 'migrations');

async function applySqlMigrationsToPglite(pglite: PGlite): Promise<void> {
  const entries = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const dir of entries) {
    const sqlPath = join(MIGRATIONS_DIR, dir, 'migration.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    await pglite.exec(sql);
  }
}

export async function createDatabaseHandle(
  options: DatabaseClientOptions,
): Promise<DatabaseHandle> {
  const { databaseUrl, autoMigratePglite = true } = options;

  if (databaseUrl.startsWith('pglite://')) {
    const target = databaseUrl.slice('pglite://'.length);
    const pglite = target === 'memory' || target === '' ? new PGlite() : new PGlite(target);
    await pglite.waitReady;

    if (autoMigratePglite) {
      // Check whether tenants table already exists (idempotent for file-backed pglite)
      const check = await pglite.query<{ exists: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'tenants') AS exists`,
      );
      if (!check.rows[0]?.exists) {
        await applySqlMigrationsToPglite(pglite);
      }
    }

    const adapter = new PrismaPGlite(pglite);
    const prisma = new PrismaClient({ adapter });
    await prisma.$connect();

    return {
      prisma,
      driver: 'pglite',
      pglite,
      async close() {
        await prisma.$disconnect();
        await pglite.close();
      },
    };
  }

  const pool = new pg.Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });
  await prisma.$connect();

  return {
    prisma,
    driver: 'pg',
    pool,
    async close() {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
