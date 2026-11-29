import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission } from '@/lib/permission-middleware'
import { ensureTireLifecycleTables } from '@/lib/tire-lifecycle'

// GET /api/tires/filters - Get unique filter options efficiently
export async function GET(request: NextRequest) {
  const authResult = await requirePermission(request, 'tire-management', 'read')
  if (authResult instanceof NextResponse) return authResult

  try {
    await db.$transaction(async tx => ensureTireLifecycleTables(tx))
    // Use explicit SQL projections for stable filter loading across the
    // deployed Prisma adapter versions. These are read-only distinct lookups.
    const [manufacturers, origins, plates, trailers, drivers] = await Promise.all([
      db.$queryRawUnsafe<any[]>(`SELECT DISTINCT "manufacturer" AS "value" FROM "tires" WHERE "deletedAt" IS NULL AND "manufacturer" IS NOT NULL ORDER BY "manufacturer" ASC`),
      db.$queryRawUnsafe<any[]>(`SELECT DISTINCT "origin" AS "value" FROM "tires" WHERE "deletedAt" IS NULL AND "origin" IS NOT NULL ORDER BY "origin" ASC`),
      db.$queryRawUnsafe<any[]>(`SELECT DISTINCT "plateNumber" AS "value" FROM "tires" WHERE "deletedAt" IS NULL AND "plateNumber" IS NOT NULL ORDER BY "plateNumber" ASC`),
      db.$queryRawUnsafe<any[]>(`SELECT DISTINCT "trailerNumber" AS "value" FROM "tires" WHERE "deletedAt" IS NULL AND "trailerNumber" IS NOT NULL ORDER BY "trailerNumber" ASC`),
      db.$queryRawUnsafe<any[]>(`SELECT DISTINCT "driverName" AS "value" FROM "tires" WHERE "deletedAt" IS NULL AND "driverName" IS NOT NULL ORDER BY "driverName" ASC`)
    ])

    return NextResponse.json({
      manufacturers: manufacturers.map(row => row.value).filter((value: unknown) => typeof value === 'string' && value.trim().length > 0),
      origins: origins.map(row => row.value).filter((value: unknown) => typeof value === 'string' && value.trim().length > 0),
      plates: plates.map(row => row.value).filter((value: unknown) => typeof value === 'string' && value.trim().length > 0),
      trailers: trailers.map(row => row.value).filter(Boolean),
      drivers: drivers.map(row => row.value).filter(Boolean)
    })
  } catch (error) {
    console.error('Error fetching filter options:', error)
    return NextResponse.json(
      { error: 'Failed to fetch filter options' },
      { status: 500 }
    )
  }
}
