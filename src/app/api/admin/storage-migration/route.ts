import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { controlDb, decryptOrganizationDatabaseUrl, getPrimaryOrganization, type OrganizationRecord } from '@/lib/db'
import { getPrimaryDatabaseUrl } from '@/lib/primary-database'
import { createStorageMigrationDatabase } from '@/lib/storage-migration-database'
import { migrateOrganizationStorage, verifyOrganizationStorage } from '@/lib/storage-migration'

export const runtime = 'nodejs'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const administrator = await requireAdmin(request)
    if (!administrator.isPrimaryOrganization) return NextResponse.json({ error: 'Primary organization administrator access required' }, { status: 403 })
    const body = await request.json().catch(() => ({})) as { execute?: boolean; verify?: boolean }
    if (body.verify === true && body.execute === true) return NextResponse.json({ error: 'Verification is read-only; execute must be false' }, { status: 400 })
    const execute = body.execute === true
    const primary = await getPrimaryOrganization()
    const organizations = await controlDb.organization.findMany({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } }) as OrganizationRecord[]
    if (!organizations.some(item => item.id === primary.id)) organizations.unshift(primary)

    type OrganizationMigrationResult = {
      organization: string
      scanned: number
      planned?: number
      migrated?: number
      skipped?: number
      failed?: number
      verified?: number
      missing?: number
      failures: Array<{
        type?: string
        source?: string
        id: string
        key?: string
        reason: string
      }>
      remaining?: Record<string, number>
      sources?: Record<string, number>
      listedObjects?: number
      orphaned?: number
      orphanKeys?: string[]
      listingError?: string
    }

    const results: OrganizationMigrationResult[] = []
    for (const organization of organizations) {
      let migrationDb: ReturnType<typeof createStorageMigrationDatabase> | undefined
      try {
        // Use a direct, parameterized pg connection for migration SQL. This
        // avoids the broken Prisma 8 raw-template compatibility bridge while
        // preserving strict per-organization database isolation.
        const databaseUrl = organization.isPrimary
          ? getPrimaryDatabaseUrl(process.env)
          : organization.encryptedDatabaseUrl
            ? decryptOrganizationDatabaseUrl(organization.encryptedDatabaseUrl)
            : (() => { throw new Error('Organization database is not configured') })()
        migrationDb = createStorageMigrationDatabase(databaseUrl)
        const result = body.verify === true
          ? await verifyOrganizationStorage(migrationDb, organization.id || organization.slug)
          : await migrateOrganizationStorage(migrationDb, organization.id || organization.slug, execute)
        results.push({ organization: organization.slug, ...result })
      } catch (error) {
        results.push({
          organization: organization.slug,
          scanned: 0,
          planned: 0,
          migrated: 0,
          skipped: 0,
          failed: 1,
          failures: [{
            type: 'organization-database',
            id: organization.id,
            reason: error instanceof Error ? error.message.slice(0, 200) : 'Database unavailable',
          }],
          remaining: {},
        })
      } finally {
        if (migrationDb) await migrationDb.close().catch(() => undefined)
      }
    }

    const totals = body.verify === true
      ? results.reduce((sum, item) => ({
          scanned: sum.scanned + item.scanned,
          verified: sum.verified + (item.verified ?? 0),
          missing: sum.missing + (item.missing ?? 0),
          failed: sum.failed + (item.failed ?? 0),
          listedObjects: sum.listedObjects + (item.listedObjects ?? 0),
          orphaned: sum.orphaned + (item.orphaned ?? 0),
        }), { scanned: 0, verified: 0, missing: 0, failed: 0, listedObjects: 0, orphaned: 0 })
      : results.reduce((sum, item) => ({
          scanned: sum.scanned + item.scanned,
          planned: sum.planned + (item.planned ?? 0),
          migrated: sum.migrated + (item.migrated ?? 0),
          skipped: sum.skipped + (item.skipped ?? 0),
          failed: sum.failed + (item.failed ?? 0),
        }), { scanned: 0, planned: 0, migrated: 0, skipped: 0, failed: 0 })

    const success = body.verify === true
      ? results.every(item =>
          (item.failed ?? 0) === 0 &&
          (item.missing ?? 0) === 0 &&
          item.failures.length === 0
        )
      : results.every(item =>
          (item.failed ?? 0) === 0 &&
          item.failures.length === 0 &&
          (!execute || Object.values(item.remaining ?? {}).every(count => count === 0))
        )

    return NextResponse.json({
      success,
      mode: body.verify === true ? 'verify' : execute ? 'migrate' : 'scan',
      totals,
      organizations: results,
      note: body.verify === true
        ? 'Read-only object verification. No database rows or storage objects were modified. Unreferenced bucket objects are reported for review and are never deleted automatically.'
        : 'Run scan first. Execute only after confirming the planned records. Repeat until every remaining counter is zero.',
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 503
    return NextResponse.json({ error: status === 503 ? 'Storage migration failed' : 'Access denied' }, { status, headers: { 'Cache-Control': 'no-store' } })
  }
}
