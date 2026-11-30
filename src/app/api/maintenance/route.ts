import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { nullableInt } from '@/lib/prisma-raw-params'
import { requireRolePermission } from '@/lib/permission-middleware'
import { syncOneDriveWorkbookAfterChange } from '@/lib/onedrive-excel-sync'
import { reconcileOilChangeInventory } from '@/lib/job-card-inventory'
import { ensureMaintenanceJobCardColumns, syncMaintenanceRecordJobCard } from '@/lib/tire-lifecycle'
import { exposeMaintenanceStoragePointers } from '@/lib/maintenance-attachment-storage'

export async function GET(request: NextRequest) {
  try {
    await requireRolePermission(request, 'maintenance', 'read')
    await db.$transaction(async tx => ensureMaintenanceJobCardColumns(tx), { timeout: 60000, maxWait: 10000 })
    // Get both truck and trailer maintenance records
    // Read maintenance rows without relation includes. The deployed ORM contract
    // may not expose the optional truck relation even though truckId is present.
    const [truckRecords, trailerRecords] = await Promise.all([
      db.maintenanceRecord.findMany({
        where: { isDeleted: false },
        orderBy: { datePerformed: 'desc' }
      }),
      db.trailerMaintenanceRecord.findMany({
        where: { isDeleted: false },
        orderBy: { datePerformed: 'desc' }
      }).catch(() => []) // Return empty array if trailer table doesn't exist
    ])
    const truckIds = [...new Set(truckRecords.map((record: any) => record.truckId).filter(Boolean))]
    const trailerIds = [...new Set(trailerRecords.map((record: any) => record.trailerId).filter(Boolean))]
    const [truckRows, trailerRows] = await Promise.all([
      truckIds.length ? db.truck.findMany({
        where: { id: { in: truckIds }, isDeleted: false },
        select: { id: true, vin: true, make: true, model: true, year: true, licensePlate: true, currentMileage: true }
      }) : Promise.resolve([]),
      trailerIds.length ? db.trailer.findMany({
        where: { id: { in: trailerIds }, isDeleted: false },
        select: { id: true, number: true }
      }) : Promise.resolve([])
    ])
    const truckById = new Map(truckRows.map((truck: any) => [truck.id, truck]))
    const trailerById = new Map(trailerRows.map((trailer: any) => [trailer.id, trailer]))

    // Attach the currently selected inventory oil item to each oil-change record for editing.
    let oilItemByRecord = new Map<string, string>()
    try {
      const linked = await db.$queryRawUnsafe<any[]>(
        `SELECT "sourceId", "itemId"
         FROM "inventory_transactions"
         WHERE "sourceType"='OIL_CHANGE'
         GROUP BY "sourceId", "itemId"
         HAVING SUM(CASE WHEN "type"='ISSUE' THEN "quantity" WHEN "type"='CUSTOMER_RETURN' THEN -"quantity" ELSE 0 END)>0`
      )
      oilItemByRecord = new Map(linked.map(row => [String(row.sourceId), String(row.itemId)]))
    } catch (error) {
      // Existing installations without oil inventory linkage remain readable.
      console.warn('Oil inventory links are not available yet:', error)
    }

    // Combine and format records
    const allRecords = [
      ...truckRecords.map((record: any) => ({
        ...record,
        truck: record.truckId ? truckById.get(record.truckId) || null : null,
        oilInventoryItemId: oilItemByRecord.get(record.id) || null
      })),
      ...trailerRecords.map((record: any) => {
        const trailer: any = record.trailerId ? trailerById.get(record.trailerId) : null
        return {
          ...record,
          trailer: trailer || null,
          // Preserve the common vehicle shape expected by the oil-change UI.
          truck: {
            id: trailer?.id || '',
            vin: '',
            make: 'Trailer',
            model: trailer?.number || '',
            year: 0,
            licensePlate: `Trailer ${trailer?.number || ''}`,
            currentMileage: 0
          }
        }
      })
    ].sort((a, b) => new Date(b.datePerformed).getTime() - new Date(a.datePerformed).getTime())

    const exposedRecords = allRecords.map((record: any) => ({
      ...record,
      attachments: exposeMaintenanceStoragePointers(record.attachments, record.id, Boolean(record.trailer)),
    }))

    return NextResponse.json({
      success: true,
      records: exposedRecords,
      pagination: { page: 1, limit: 100, total: allRecords.length, pages: 1 },
      summary: {
        totalCost: allRecords.reduce((sum, r) => sum + (r.totalCost || 0), 0),
        completedCount: allRecords.filter(r => r.status === 'COMPLETED').length,
        inProgressCount: allRecords.filter(r => r.status === 'IN_PROGRESS').length,
        scheduledCount: allRecords.filter(r => r.status === 'SCHEDULED').length
      }
    })
  } catch (error) {
    console.error('Maintenance error:', error)
    const unauthorized = error instanceof Error && ['No token provided', 'Invalid token'].includes(error.message)
    const forbidden = error instanceof Error && error.message === 'Insufficient permissions'
    return NextResponse.json({ success: false, error: unauthorized ? 'Authentication required' : forbidden ? 'Access denied' : 'Failed to fetch maintenance records' }, { status: unauthorized ? 401 : forbidden ? 403 : 503 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRolePermission(request, 'maintenance', 'create')
    const body = await request.json()

    // Check if the selected vehicle is a trailer by checking if it exists in trailer table
    let isTrailer = false
    try {
      const trailer = body.truckId ? await db.trailer.findUnique({ where: { id: body.truckId } }) : null
      isTrailer = !!trailer
    } catch (e) {
      // If trailer table doesn't exist, treat as truck
      isTrailer = false
    }
    
    let record
    if (isTrailer) {
      // Create trailer maintenance record
      record = await db.$transaction(async tx => {
        await ensureMaintenanceJobCardColumns(tx)
        const datePerformed = new Date(body.datePerformed)
        const partsCost = parseFloat(body.partsCost) || 0
        const laborCost = parseFloat(body.laborCost) || 0
        const created = await tx.trailerMaintenanceRecord.create({
          data: {
            trailerId: body.truckId,
            serviceType: body.serviceType,
            description: body.description,
            datePerformed,
            partsCost,
            laborCost,
            totalCost: partsCost + laborCost,
            mechanicId: body.mechanicId || null,
            mechanicName: body.mechanicName || null,
            driverName: body.driverName || null,
            status: body.status || 'COMPLETED'
          }
        })
        const jobCardId = await syncMaintenanceRecordJobCard(tx, {
          recordId: created.id,
          vehicle: { vehicleType: 'trailer', vehicleId: body.truckId },
          eventAt: datePerformed,
          serviceType: body.serviceType || 'MAINTENANCE',
          description: body.description,
          driverName: body.driverName,
          mechanicName: body.mechanicName,
          partsCost,
          laborCost,
          userId: user.id,
          creationSource: 'UNKNOWN'
        })
        return tx.trailerMaintenanceRecord.update({ where: { id: created.id }, data: { jobCardId } })
      })
    } else {
      // Create truck maintenance record
      const data = {
        truckId: body.truckId || null,
        vehiclePlateNumber: body.vehiclePlateNumber || null,
        serviceType: body.serviceType,
        description: body.description,
        datePerformed: new Date(body.datePerformed),
        partsCost: parseFloat(body.partsCost) || 0,
        laborCost: parseFloat(body.laborCost) || 0,
        totalCost: (parseFloat(body.partsCost) || 0) + (parseFloat(body.laborCost) || 0),
        status: body.status || 'COMPLETED',
        mechanicId: body.mechanicId || null,
        mechanicName: body.mechanicName || null,
        driverName: body.driverName || null,
        isOilChange: body.isOilChange === true || /oil/i.test(String(body.serviceType || '')),
        oilQuantityLiters: body.oilQuantityLiters ? parseFloat(body.oilQuantityLiters) : null,
        oilChangeInterval: body.oilChangeInterval ? parseInt(body.oilChangeInterval) : null,
        currentMileage: body.currentMileage ? parseInt(body.currentMileage) : null,
        nextServiceDue: body.nextServiceDue ? new Date(body.nextServiceDue) : null,
        notes: body.notes || null
      }
      record = await db.$transaction(async tx => {
        await ensureMaintenanceJobCardColumns(tx)
        const created = await tx.maintenanceRecord.create({ data })
        const datePerformed = new Date(body.datePerformed)
        const partsCost = Number(data.partsCost || 0)
        const laborCost = Number(data.laborCost || 0)
        const isOilService = Boolean(data.isOilChange || /oil/i.test(String(data.serviceType || '')))
        const jobCardId = await syncMaintenanceRecordJobCard(tx, {
          recordId: created.id,
          vehicle: body.truckId ? { vehicleType: 'truck', vehicleId: body.truckId } : null,
          eventAt: datePerformed,
          serviceType: data.serviceType || (isOilService ? 'OIL CHANGE' : 'MAINTENANCE'),
          description: data.description,
          odometerKm: data.currentMileage,
          driverName: data.driverName,
          mechanicName: data.mechanicName,
          partsCost,
          laborCost,
          userId: user.id,
          creationSource: isOilService ? 'OIL' : 'UNKNOWN'
        })
        const linkedRecord = await tx.maintenanceRecord.update({ where: { id: created.id }, data: { jobCardId } })
        if (isOilService && body.oilInventoryItemId && body.truckId) {
          await reconcileOilChangeInventory(tx, {
            maintenanceId: created.id,
            inventoryItemId: body.oilInventoryItemId,
            quantityLiters: body.oilQuantityLiters,
            transactionDate: datePerformed,
            vehicleId: body.truckId,
            userId: user.id,
            jobCardId
          })
        }
        if (body.truckId) {
          const mileageValue = Number(body.currentMileage)
          const mileage = Number.isInteger(mileageValue) && mileageValue >= 0 ? mileageValue : null
          const isOilChange = body.isOilChange === true || /oil/i.test(String(body.serviceType || ''))
          await tx.$executeRawUnsafe(
            `UPDATE "trucks"
             SET "currentMileage" = CASE WHEN $2::integer IS NULL THEN "currentMileage" ELSE GREATEST("currentMileage", $2::integer) END,
                 "lastOilChange" = CASE WHEN $3::boolean AND ("lastOilChange" IS NULL OR "lastOilChange" < $4::timestamp(3)) THEN $4::timestamp(3) ELSE "lastOilChange" END,
                 "updatedAt" = NOW()
             WHERE "id" = $1 AND "isDeleted" = false`,
            body.truckId, nullableInt(mileage), isOilChange, datePerformed.toISOString()
          )
        }
        return linkedRecord
      })
    }

    await syncOneDriveWorkbookAfterChange()
    return NextResponse.json(record)
  } catch (error) {
    console.error('Maintenance POST error:', error)
    const unauthorized = error instanceof Error && ['No token provided', 'Invalid token'].includes(error.message)
    const forbidden = error instanceof Error && error.message === 'Insufficient permissions'
    const insufficient = error instanceof Error && error.message.includes('Insufficient oil stock')
    return NextResponse.json({ error: unauthorized ? 'Authentication required' : forbidden ? 'Manager access required' : error instanceof Error ? error.message : 'Failed to create record' }, { status: unauthorized ? 401 : forbidden ? 403 : insufficient ? 409 : error instanceof Error && error.message.includes('Selected vehicle was not found') ? 400 : 500 })
  }
}
