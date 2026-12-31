import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

export type PlatformDataBackend = 'firestore' | 'dual' | 'postgres'

/**
 * Storage backend selector for zero-downtime migration.
 * Defaults to 'firestore' so deployments remain safe before Neon tables are
 * migrated and backfilled. Set PLATFORM_DATA_BACKEND=dual during backfill/soak
 * and PLATFORM_DATA_BACKEND=postgres after cutover.
 */
export function getPlatformDataBackend(): PlatformDataBackend {
  const raw = (process.env.PLATFORM_DATA_BACKEND || 'firestore').trim().toLowerCase()
  if (raw === 'dual' || raw === 'postgres') return raw
  return 'firestore'
}

export function shouldUsePostgres(): boolean {
  const mode = getPlatformDataBackend()
  return mode === 'dual' || mode === 'postgres'
}

export function shouldUseFirestore(): boolean {
  const mode = getPlatformDataBackend()
  return mode === 'firestore' || mode === 'dual'
}

export function shouldFallbackToFirestore(): boolean {
  const mode = getPlatformDataBackend()
  if (mode === 'firestore' || mode === 'dual') return true
  return process.env.PLATFORM_POSTGRES_FALLBACK_TO_FIRESTORE !== 'false'
}

type PlatformDbGlobal = {
  __dcpPlatformConn?: postgres.Sql
  __dcpPlatformDb?: PostgresJsDatabase
  __dcpPlatformUrl?: string
  __dcpTestDbOverride?: PostgresJsDatabase | null
}

const g = globalThis as unknown as PlatformDbGlobal

/**
 * Lazy, non-throwing Postgres/Drizzle singleton for platform routes.
 * Returns null if DATABASE_URL is not configured so routes can fall back
 * cleanly without crashing at module import time.
 */
export function setPlatformDbForTesting(db: PostgresJsDatabase | null): void {
  if (process.env.NODE_ENV !== 'test' && process.env.DCP_ALLOW_TEST_DB_OVERRIDE !== '1') {
    throw new Error('setPlatformDbForTesting is only allowed in test environments.')
  }
  g.__dcpTestDbOverride = db
}

export function getPlatformDb(): PostgresJsDatabase | null {
  if (
    (process.env.NODE_ENV === 'test' || process.env.DCP_ALLOW_TEST_DB_OVERRIDE === '1') &&
    g.__dcpTestDbOverride
  ) {
    return g.__dcpTestDbOverride
  }

  const url = process.env.DATABASE_URL?.trim()
  if (!url) return null

  if (g.__dcpPlatformDb && g.__dcpPlatformUrl === url) {
    return g.__dcpPlatformDb
  }

  const conn = postgres(url, {
    prepare: false, // Required for Neon pooled (-pooler) connections
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
  })
  const db = drizzle(conn)

  g.__dcpPlatformConn = conn
  g.__dcpPlatformDb = db
  g.__dcpPlatformUrl = url
  return db
}

export async function checkPostgresHealth(): Promise<'connected' | 'not_configured' | 'error'> {
  const url = process.env.DATABASE_URL?.trim()
  if (!url) return 'not_configured'

  try {
    getPlatformDb()
    if (!g.__dcpPlatformConn) return 'not_configured'
    await g.__dcpPlatformConn`SELECT 1`
    return 'connected'
  } catch {
    return 'error'
  }
}

export async function closePlatformDb(): Promise<void> {
  if (g.__dcpPlatformConn) {
    try {
      await g.__dcpPlatformConn.end({ timeout: 5 })
    } catch {
      // ignore close error
    }
  }
  g.__dcpPlatformConn = undefined
  g.__dcpPlatformDb = undefined
  g.__dcpPlatformUrl = undefined
}
