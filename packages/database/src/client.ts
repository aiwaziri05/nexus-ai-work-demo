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
  await pglite.exec(`
    CREATE TABLE IF NOT EXISTS _nexus_pglite_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await pglite.query<{ name: string }>(
    `SELECT name FROM _nexus_pglite_migrations`,
  );
  const applied = new Set(appliedRes.rows.map((r) => r.name));

  // Backfill tracking safely for pre-existing local .pglite files created before migration tracking
  if (applied.size === 0) {
    const tableCheck = await pglite.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('tenants', 'agent_configs')`,
    );
    const existingTables = new Set(tableCheck.rows.map((r) => r.table_name));
    if (existingTables.has('tenants')) {
      await pglite.query(
        `INSERT INTO _nexus_pglite_migrations (name) VALUES ('0001_init'), ('0002_rls_and_roles') ON CONFLICT DO NOTHING`,
      );
      applied.add('0001_init');
      applied.add('0002_rls_and_roles');
    }
    if (existingTables.has('agent_configs')) {
      await pglite.query(
        `INSERT INTO _nexus_pglite_migrations (name) VALUES ('0003_ai_orchestration') ON CONFLICT DO NOTHING`,
      );
      applied.add('0003_ai_orchestration');
    }
  }

  const entries = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const dir of entries) {
    if (applied.has(dir)) {
      continue;
    }
    const sqlPath = join(MIGRATIONS_DIR, dir, 'migration.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    await pglite.exec(sql);
    await pglite.query(
      `INSERT INTO _nexus_pglite_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`,
      [dir],
    );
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
      await applySqlMigrationsToPglite(pglite);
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
