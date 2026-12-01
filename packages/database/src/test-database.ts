import { isAcceptedDatabaseServerAddress, isLoopbackHost } from './database-url';

export type IsolatedDatabaseKind = 'integration' | 'e2e';

function databaseNameFromUrl(parsed: URL): string {
  return decodeURIComponent(parsed.pathname.replace(/^\//, '').split('/')[0] ?? '');
}

export function assertIsolatedDatabaseUrl(databaseUrl: string, kind: IsolatedDatabaseKind): URL {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run tests because NODE_ENV=production');
  }
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('Refusing to run tests: the database URL is not valid');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!isLoopbackHost(host)) {
    throw new Error(
      `Refusing host "${host || '(empty)'}". Tests cannot use an inherited remote database server.`,
    );
  }
  const databaseName = databaseNameFromUrl(parsed);
  if (
    !databaseName ||
    databaseName === 'sgr_registry' ||
    databaseName === 'postgres' ||
    /prod/i.test(databaseName)
  ) {
    throw new Error(
      `Refusing database "${databaseName || '(empty)'}". Development and production databases are not test targets.`,
    );
  }
  if (kind === 'e2e' && databaseName !== 'sgr_registry_e2e') {
    throw new Error(`Refusing database "${databaseName}". Playwright must use sgr_registry_e2e.`);
  }
  if (kind === 'integration' && !databaseName.endsWith('_test')) {
    throw new Error(
      `Refusing database "${databaseName}". Integration tests must use a name ending in _test.`,
    );
  }
  return parsed;
}

export async function assertConnectedIsolatedDatabase(
  databaseUrl: string,
  kind: IsolatedDatabaseKind,
): Promise<string> {
  const expected = databaseNameFromUrl(assertIsolatedDatabaseUrl(databaseUrl, kind));
  const { Pool } = await import('pg');
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 3000,
    max: 1,
  });
  try {
    const result = await pool.query<{ name: string; addr: string }>(
      `SELECT current_database() AS name, COALESCE(host(inet_server_addr()), 'local') AS addr`,
    );
    const row = result.rows[0];
    if (!row || row.name !== expected) {
      throw new Error(
        `Connected database "${row?.name ?? '(none)'}" does not match the requested "${expected}". Stopping before any write.`,
      );
    }
    if (!isAcceptedDatabaseServerAddress(row.addr)) {
      throw new Error(
        `Connected PostgreSQL server "${row.addr}" is not a local or private Docker address. Stopping before any write.`,
      );
    }
    return row.name;
  } finally {
    await pool.end();
  }
}

export function assertSafeTestDatabaseUrl(databaseUrl: string): URL {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run integration tests because NODE_ENV=production');
  }

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error(
      'Refusing to run integration tests: TEST_DATABASE_URL is not a valid PostgreSQL URL',
    );
  }

  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, '').split('/')[0] ?? '');
  if (!databaseName.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests: database name "${databaseName || '(empty)'}" must end with "_test". ` +
        'Set TEST_DATABASE_URL to a dedicated test database. Development and production databases will not be used.',
    );
  }

  return parsed;
}
