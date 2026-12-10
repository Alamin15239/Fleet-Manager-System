import { NextRequest, NextResponse } from 'next/server'
import { controlDb } from '@/lib/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Keep approved bank-transfer history, but move approvals whose organization
 * registry row has been removed out of the active APPROVED state.
 *
 * This is deliberately a soft reconciliation: payment references and request
 * rows are retained for audit. It never deletes tenant databases or the
 * primary Fleet Manager organization.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET is not configured.' }, { status: 503 })
  }
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const reconciled = await controlDb.$queryRaw<Array<{ id: string; paymentReference: string }>>`
      UPDATE "organization_purchase_requests" AS purchase
      SET
        "status" = 'ORGANIZATION_REMOVED',
        "reviewNote" = CASE
          WHEN NULLIF(BTRIM(purchase."reviewNote"), '') IS NULL
            THEN 'System reconciliation: approved organization registry record no longer exists.'
          ELSE BTRIM(purchase."reviewNote") || E'\\n' ||
            'System reconciliation: approved organization registry record no longer exists.'
        END,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE purchase."status" = 'APPROVED'
        AND purchase."organizationId" IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM "organizations" AS organization
          WHERE organization."id" = purchase."organizationId"
        )
      RETURNING purchase."id", purchase."paymentReference"
    `

    return NextResponse.json({
      success: true,
      reconciledCount: reconciled.length,
      reconciledRequestIds: reconciled.map((item) => item.id),
      auditHistoryPreserved: true,
    }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } })
  } catch (error) {
    console.error('Orphaned organization reconciliation failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Could not reconcile orphaned organization approvals.' }, { status: 502 })
  }
}
