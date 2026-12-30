#!/usr/bin/env node
/**
 * Idempotent Firestore JSON Export -> Neon Postgres Backfill Script.
 *
 * DRY-RUN IS THE DEFAULT. No database writes occur unless --apply is explicitly passed.
 *
 * Usage:
 *   node --experimental-strip-types --no-warnings scripts/backfill-firestore-to-neon.mjs --input export.json
 *   DATABASE_URL="postgres://..." node --experimental-strip-types --no-warnings scripts/backfill-firestore-to-neon.mjs --input export.json --apply
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildBackfillPlan } from '../lib/db/backfill-transform.ts'

function parseArgs(argv) {
  let inputPath = null
  let apply = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) {
      inputPath = argv[++i]
    } else if (argv[i] === '--apply') {
      apply = true
    }
  }
  return { inputPath, apply }
}

const { inputPath, apply } = parseArgs(process.argv.slice(2))

if (!inputPath) {
  console.error('Usage: backfill-firestore-to-neon.mjs --input <firestore-export.json> [--apply]')
  process.exit(1)
}

const resolvedInput = path.resolve(process.cwd(), inputPath)
const raw = fs.readFileSync(resolvedInput, 'utf8')
const snapshot = JSON.parse(raw)
const plan = buildBackfillPlan(snapshot)

const summary = {
  dryRun: !apply,
  counts: {
    repairRequests: plan.repairRequests.length,
    appUsers: plan.appUsers.length,
    adminSettings: plan.adminSettings.length,
    securityEvents: plan.securityEvents.length,
    webhookEvents: plan.webhookEvents.length,
    auditLogs: plan.auditLogs.length,
    skipped: plan.skipped.length,
  },
}

if (!apply) {
  console.log(JSON.stringify(summary, null, 2))
  process.exit(0)
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required when --apply is specified.')
  process.exit(1)
}

const store = await import('../lib/db/platform-store.ts')
const { closePlatformDb } = await import('../lib/db/platform-db.ts')

try {
  const repairOutcomes = { inserted: 0, updated: 0, skipped_newer: 0, not_configured: 0 }
  for (const r of plan.repairRequests) {
    const outcome = await store.upsertRepairRequestBackfillPg(r)
    repairOutcomes[outcome] = (repairOutcomes[outcome] || 0) + 1
  }
  for (const u of plan.appUsers) {
    await store.upsertAppUserPg(u)
  }
  for (const s of plan.adminSettings) {
    await store.upsertAdminSettingPg(s.key, s.value)
  }
  for (const e of plan.securityEvents) {
    await store.recordSecurityEventPg(e)
  }
  for (const w of plan.webhookEvents) {
    await store.recordWebhookEventPg(w)
  }
  for (const a of plan.auditLogs) {
    await store.appendAuditLogPg(a)
  }
  console.log(JSON.stringify({ ...summary, repairOutcomes, applied: true }, null, 2))
} finally {
  await closePlatformDb()
}
