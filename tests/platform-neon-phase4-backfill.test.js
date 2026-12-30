const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const repoRoot = path.resolve(__dirname, '..')

const SYNTHETIC_EXPORT = {
  repair_requests: {
    'DCP-RMS-500001': {
      rmsNumber: 'DCP-RMS-500001',
      status: 'bench_triage',
      claimedByUid: 'auth0|synth-user-1',
      itemDetails: { deviceBrand: 'Apple', deviceModel: 'iPhone 15 Pro' },
      shippingKit: { recipientName: 'Synthetic Customer', email: 'Customer@Example.com' },
      sopChecklist: { backedUp: true, locksDisabled: true, batteryUnder30: true, accessoriesRemoved: true },
      termsAcceptance: { accepted: true, acceptedAt: '2026-12-20T00:00:00.000Z', termsVersion: '2026-10' },
      estimatedCost: { part: 129.99, labor: 35, shipping: 0, total: 164.99 },
      createdAt: { _seconds: 1766188800, _nanoseconds: 0 },
      updatedAt: { _seconds: 1766275200, _nanoseconds: 0 },
    },
    'DCP-RMS-BAD': {
      status: 'kit_requested',
      // Missing email -> should be skipped safely
    },
  },
  users: {
    owner_doc: {
      uid: 'owner_doc',
      auth0Sub: 'auth0|owner-ryan',
      email: 'ryan@displaycellpros.com',
      role: 'owner',
      emailVerified: true,
    },
    spoof_doc: {
      uid: 'spoof_doc',
      auth0Sub: 'auth0|attacker',
      email: 'attacker@example.com',
      role: 'owner', // Must be downgraded to 'User' because email is not on allowlist
      emailVerified: true,
    },
  },
  auth0_users: {
    'auth0|owner-ryan': {
      userId: 'auth0|owner-ryan',
      email: 'ryan@displaycellpros.com',
      emailVerified: true,
      personaInquiryId: 'inq_synth_99',
      verificationStatus: 'approved',
      loginsCount: 7,
    },
  },
  admin_settings: {
    slack_notifications: {
      slackChannel: '#alerts',
      taskFailureRetryThreshold: 5,
      queueAutoRetry: true,
    },
  },
  security_events: {
    evt1: {
      type: 'RATE_LIMIT_EXCEEDED',
      severity: 'medium',
      path: '/api/repair-requests',
      clientIp: '203.0.113.10',
    },
  },
  webhook_events: {
    'auth0-persona_key1': {
      source: 'auth0-persona',
      userId: 'auth0|owner-ryan',
    },
  },
  audit_logs: {
    log1: {
      eventType: 'AUTH0_PERSONA_PROFILE_SYNC',
      userId: 'auth0|owner-ryan',
      email: 'ryan@displaycellpros.com',
      personaInquiryId: 'inq_synth_99',
      timestamp: '2026-12-20T12:00:00.000Z',
    },
  },
}

describe('Phase 4: Idempotent Backfill Transform & Dry-Run CLI (Synthetic Data Only)', () => {
  test('buildBackfillPlan normalizes all 6 collections, enforces owner allowlist, and is deterministic', () => {
    const modUrl = pathToFileURL(path.join(repoRoot, 'lib/db/backfill-transform.ts')).href
    const script = `
      const m = await import(${JSON.stringify(modUrl)});
      const input = ${JSON.stringify(SYNTHETIC_EXPORT)};
      const run1 = m.buildBackfillPlan(input);
      const run2 = m.buildBackfillPlan(input);
      console.log(JSON.stringify({ run1, identical: JSON.stringify(run1) === JSON.stringify(run2) }));
    `
    const out = execFileSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', '-e', script],
      { cwd: repoRoot, encoding: 'utf8' }
    )
    const { run1, identical } = JSON.parse(out.trim().split('\n').pop())

    expect(identical).toBe(true)
    expect(run1.repairRequests).toHaveLength(1)
    expect(run1.repairRequests[0].customerEmail).toBe('customer@example.com')
    expect(run1.repairRequests[0].claimedBySub).toBe('auth0|synth-user-1')
    expect(run1.skipped).toHaveLength(1)
    expect(run1.skipped[0].docId).toBe('DCP-RMS-BAD')

    // users + auth0_users merged cleanly and owner allowlist enforced
    expect(run1.appUsers).toHaveLength(2)
    const owner = run1.appUsers.find((u) => u.email === 'ryan@displaycellpros.com')
    const attacker = run1.appUsers.find((u) => u.email === 'attacker@example.com')
    expect(owner.role).toBe('owner')
    expect(owner.personaInquiryId).toBe('inq_synth_99')
    expect(owner.loginsCount).toBe(7)
    expect(attacker.role).toBe('User')

    expect(run1.adminSettings).toHaveLength(1)
    expect(run1.securityEvents).toHaveLength(1)
    expect(run1.webhookEvents).toHaveLength(1)
    expect(run1.auditLogs).toHaveLength(1)
  })

  test('CLI backfill script defaults to dry-run without touching any database', () => {
    const tmpFile = path.join(os.tmpdir(), `dcp-synthetic-export-${Date.now()}.json`)
    fs.writeFileSync(tmpFile, JSON.stringify(SYNTHETIC_EXPORT), 'utf8')
    try {
      const out = execFileSync(
        process.execPath,
        [
          '--experimental-strip-types',
          '--no-warnings',
          path.join(repoRoot, 'scripts/backfill-firestore-to-neon.mjs'),
          '--input',
          tmpFile,
        ],
        {
          cwd: repoRoot,
          env: { ...process.env, DATABASE_URL: '' },
          encoding: 'utf8',
        }
      )
      const parsed = JSON.parse(out)
      expect(parsed.dryRun).toBe(true)
      expect(parsed.counts).toEqual({
        repairRequests: 1,
        appUsers: 2,
        adminSettings: 1,
        securityEvents: 1,
        webhookEvents: 1,
        auditLogs: 1,
        skipped: 1,
      })
    } finally {
      fs.rmSync(tmpFile, { force: true })
    }
  })
})
