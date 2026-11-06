import { prepareTestDatabase } from '@facilitoo/db/testing';

/** Migrates the test database once per run, when the database tests are enabled. */
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (url) await prepareTestDatabase(url);
}
