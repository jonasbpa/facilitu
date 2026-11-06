import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from './generated/prisma/client.js';

/** node-postgres driver adapter, for classes that extend PrismaClient (the api's PrismaService). */
export function createDbAdapter(databaseUrl: string): PrismaPg {
  return new PrismaPg({ connectionString: databaseUrl });
}

/** Prisma client over the node-postgres driver adapter. */
export function createDbClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: createDbAdapter(databaseUrl) });
}
