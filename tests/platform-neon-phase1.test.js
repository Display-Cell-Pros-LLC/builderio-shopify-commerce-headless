const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const repoRoot = path.resolve(__dirname, '..')
const migrationPath = path.join(repoRoot, 'drizzle/0001_firebase_neon_platform.sql')

function runTsSnippet(code, extraEnv = {}) {
  const out = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '-e', code],
    {
      cwd: repoRoot,
      env: { ...process.env, ...extraEnv },
      encoding: 'utf8',
    }
  )
  return JSON.parse(out.trim().split('\n').pop())
}

describe('Phase 1: Neon/Drizzle Platform Schema, Storage Mode & Access Control', () => {
  test('SQL migration 0001_firebase_neon_platform.sql is additive-only and idempotent', () => {
    expect(fs.existsSync(migrationPath)).toBe(true)
    const sql = fs.readFileSync(migrationPath, 'utf8')

    // Must create all 6 platform tables with IF NOT EXISTS
    for (const table of [
      'repair_requests',
      'app_users',
      'admin_settings',
      'security_events',
      'webhook_events',
      'audit_logs',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`)
    }

    // Must never contain destructive DDL/DML
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN|INDEX|SCHEMA)\b/i)
    expect(sql).not.toMatch(/\bTRUNCATE\b/i)
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b/i)
  })

  test('storage backend defaults to firestore and getPlatformDb() does not throw without DATABASE_URL', () => {
    const modUrl = pathToFileURL(path.join(repoRoot, 'lib/db/platform-db.ts')).href
    const res = runTsSnippet(
      `
      const m = await import(${JSON.stringify(modUrl)});
      delete process.env.PLATFORM_DATA_BACKEND;
      delete process.env.DATABASE_URL;
      const defaultMode = m.getPlatformDataBackend();
      const dbWhenUnset = m.getPlatformDb();
      process.env.PLATFORM_DATA_BACKEND = 'dual';
      const dualMode = { mode: m.getPlatformDataBackend(), pg: m.shouldUsePostgres(), fs: m.shouldUseFirestore(), fb: m.shouldFallbackToFirestore() };
      process.env.PLATFORM_DATA_BACKEND = 'postgres';
      const pgMode = { mode: m.getPlatformDataBackend(), pg: m.shouldUsePostgres(), fs: m.shouldUseFirestore(), fb: m.shouldFallbackToFirestore() };
      process.env.PLATFORM_POSTGRES_FALLBACK_TO_FIRESTORE = 'false';
      const pgStrictFb = m.shouldFallbackToFirestore();
      console.log(JSON.stringify({ defaultMode, dbWhenUnset, dualMode, pgMode, pgStrictFb }));
      `,
      { DATABASE_URL: '', PLATFORM_DATA_BACKEND: '' }
    )

    expect(res.defaultMode).toBe('firestore')
    expect(res.dbWhenUnset).toBeNull()
    expect(res.dualMode).toEqual({ mode: 'dual', pg: true, fs: true, fb: true })
    expect(res.pgMode).toEqual({ mode: 'postgres', pg: true, fs: false, fb: true })
    expect(res.pgStrictFb).toBe(false)
  })

  test('sendRepairStatusUpdateEmail skips unchanged status and missing API key, and escapes HTML', () => {
    const modUrl = pathToFileURL(path.join(repoRoot, 'lib/repair-status-email.ts')).href
    const res = runTsSnippet(
      `
      const m = await import(${JSON.stringify(modUrl)});
      const unchanged = await m.sendRepairStatusUpdateEmail({
        rmsNumber: 'DCP-RMS-111111',
        customerEmail: 'cust@example.com',
        oldStatus: 'bench_triage',
        newStatus: 'bench_triage',
      });
      delete process.env.SENDGRID_API_KEY;
      const noKey = await m.sendRepairStatusUpdateEmail({
        rmsNumber: 'DCP-RMS-111111',
        customerEmail: 'cust@example.com',
        oldStatus: 'kit_requested',
        newStatus: 'bench_triage',
      });
      let sentBody = null;
      globalThis.fetch = async (_url, opts) => {
        sentBody = JSON.parse(opts.body);
        return { ok: true, status: 202 };
      };
      process.env.SENDGRID_API_KEY = 'SG.test-key';
      const sent = await m.sendRepairStatusUpdateEmail({
        rmsNumber: 'DCP-RMS-111111',
        customerEmail: 'cust@example.com',
        deviceModel: '<script>alert(1)</script> iPhone 15',
        oldStatus: 'kit_requested',
        newStatus: 'bench_triage',
      });
      console.log(JSON.stringify({ unchanged, noKey, sent, html: sentBody?.content?.[0]?.value || '' }));
      `
    )

    expect(res.unchanged).toEqual({ sent: false, skippedReason: 'status_unchanged' })
    expect(res.noKey).toEqual({ sent: false, skippedReason: 'sendgrid_not_configured' })
    expect(res.sent).toEqual({ sent: true })
    expect(res.html).not.toContain('<script>')
    expect(res.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  test('admin API routes enforce strict verified-owner session and owner allowlist', () => {
    const usersRoute = fs.readFileSync(path.join(repoRoot, 'pages/api/admin/users.ts'), 'utf8')
    const secRoute = fs.readFileSync(path.join(repoRoot, 'pages/api/admin/security-events.ts'), 'utf8')
    const rmsRoute = fs.readFileSync(path.join(repoRoot, 'pages/api/repair-requests/[rms].ts'), 'utf8')

    expect(usersRoute).toContain('isAdminSession(req)')
    expect(usersRoute).toContain('isAdminEmail(storedEmail)')
    expect(usersRoute).toContain("res.setHeader('Cache-Control', 'no-store')")

    expect(secRoute).toContain('isAdminSession(req)')
    expect(secRoute).toContain("res.setHeader('Cache-Control', 'no-store')")

    expect(rmsRoute).toContain("req.method === 'PATCH'")
    expect(rmsRoute).toContain('isAdminSession(req)')
    expect(rmsRoute).toContain('sendRepairStatusUpdateEmail')
  })

  test('lookupRepair isolates customer records so wrong email returns null identically to missing RMS', () => {
    const modUrl = pathToFileURL(path.join(repoRoot, 'lib/repair-lookup.ts')).href
    const res = runTsSnippet(`
      const m = await import(${JSON.stringify(modUrl)});
      const source = {
        async get(rms) {
          if (rms !== 'DCP-RMS-900001') return null;
          return {
            rmsNumber: rms,
            status: 'bench_triage',
            shippingKit: { email: 'alice@example.com' },
            itemDetails: { deviceBrand: 'Apple', deviceModel: 'iPhone 15 Pro' },
          };
        },
      };
      const match = await m.lookupRepair(source, 'DCP-RMS-900001', 'alice@example.com');
      const wrongEmail = await m.lookupRepair(source, 'DCP-RMS-900001', 'bob@example.com');
      const missing = await m.lookupRepair(source, 'DCP-RMS-999999', 'alice@example.com');
      console.log(JSON.stringify({ match, wrongEmail, missing }));
    `)

    expect(res.match).toMatchObject({
      rmsNumber: 'DCP-RMS-900001',
      deviceModel: 'Apple iPhone 15 Pro',
      status: 'bench_triage',
    })
    expect(res.wrongEmail).toBeNull()
    expect(res.missing).toBeNull()
  })
})
