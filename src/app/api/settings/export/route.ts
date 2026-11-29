import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { db } from '@/lib/db'
import { archiveImportFile } from '@/lib/import-file-storage'

export const runtime = 'nodejs'

export async function GET(request: NextRequest) {
  try {
    const administrator = await requireAdmin(request)
    const settings = await db.settings.findFirst({
      orderBy: { updatedAt: 'desc' },
      select: {
        currencySymbol: true,
        currencyCode: true,
        currencyName: true,
        decimalPlaces: true,
        thousandsSeparator: true,
        decimalSeparator: true,
        symbolPosition: true,
        companyName: true,
        companyAddress: true,
        companyPhone: true,
        companyEmail: true,
        acceptedPaymentMethods: true,
        timezone: true,
        dateFormat: true,
        maintenanceIntervals: true,
        notifications: true,
        rolePermissions: true,
        updatedAt: true,
      },
    })

    const date = new Date().toISOString().slice(0, 10)
    const fileName = `fleet-settings-${date}.json`
    const payload = JSON.stringify({ format: 'fleet-manager-settings', exportedAt: new Date().toISOString(), settings }, null, 2)
    const archived = await archiveImportFile({
      organizationId: administrator.organizationId || administrator.organizationSlug || 'primary',
      userId: administrator.id,
      module: 'admin-settings-exports',
      fileName,
      contentType: 'application/json',
      body: Buffer.from(payload),
      documentType: 'report',
      category: 'generated-report',
    })
    return new NextResponse(payload, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'X-Storage-Url': archived.url,
        'X-Storage-Id': archived.id,
        'Cache-Control': 'no-store, max-age=0',
      },
    })
  } catch (error) {
    const unauthorized = error instanceof Error && ['No token provided', 'Invalid token'].includes(error.message)
    const forbidden = error instanceof Error && error.message === 'Insufficient permissions'
    console.error('Settings export failed:', error)
    return NextResponse.json(
      { error: unauthorized ? 'Authentication required' : forbidden ? 'Administrator access required' : 'Settings export failed' },
      { status: unauthorized ? 401 : forbidden ? 403 : 503 },
    )
  }
}
