import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireRolePermission } from '@/lib/permission-middleware'
import { getOrCreateOpenJobCard } from '@/lib/tire-lifecycle'
import { nullableFloat, nullableText } from '@/lib/prisma-raw-params'

async function ensureInventorySchema() {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "inventory_items" (
      "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "partNumber" TEXT,
      "category" TEXT NOT NULL DEFAULT 'GENERAL', "unit" TEXT NOT NULL DEFAULT 'pcs',
      "oilGrade" TEXT, "reorderLevel" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`)
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_partNumber_key" ON "inventory_items"("partNumber") WHERE "partNumber" IS NOT NULL`)
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "inventory_transactions" (
      "id" TEXT PRIMARY KEY, "itemId" TEXT NOT NULL REFERENCES "inventory_items"("id") ON DELETE RESTRICT,
      "type" TEXT NOT NULL, "quantity" DOUBLE PRECISION NOT NULL,
      "transactionDate" TIMESTAMP(3) NOT NULL, "reference" TEXT,
      "vehicleType" TEXT, "vehicleId" TEXT, "jobCardId" TEXT,
      "unitCost" DOUBLE PRECISION, "notes" TEXT, "createdById" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`)
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "inventory_transactions_itemId_date_idx" ON "inventory_transactions"("itemId", "transactionDate" DESC)`)
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "inventory_transactions_vehicle_idx" ON "inventory_transactions"("vehicleType", "vehicleId")`)
  await db.$executeRawUnsafe(`ALTER TABLE "inventory_transactions" ADD COLUMN IF NOT EXISTS "sourceType" TEXT`)
  await db.$executeRawUnsafe(`ALTER TABLE "inventory_transactions" ADD COLUMN IF NOT EXISTS "sourceId" TEXT`)
}

export async function GET(request: NextRequest) {
  try {
    await requireRolePermission(request, 'maintenance', 'read')
    await ensureInventorySchema()
    const items = await db.$queryRawUnsafe<any[]>(`
      SELECT i."id", i."name", i."partNumber", i."category", i."unit", i."oilGrade",
        i."reorderLevel", i."createdAt", i."updatedAt",
        COALESCE(SUM(CASE
          WHEN t."type" IN ('OPENING','PURCHASE','CUSTOMER_RETURN','ADJUSTMENT_IN') THEN t."quantity"
          WHEN t."type" IN ('ISSUE','SUPPLIER_RETURN','ADJUSTMENT_OUT') THEN -t."quantity"
          ELSE 0 END),0)::float AS "stockQty"
      FROM "inventory_items" i LEFT JOIN "inventory_transactions" t ON t."itemId"=i."id"
      GROUP BY i."id" ORDER BY i."name" ASC`)
    const transactions = await db.$queryRawUnsafe<any[]>(`
      SELECT t."id", t."itemId", t."type", t."quantity", t."transactionDate", t."reference",
        t."vehicleType", t."vehicleId", t."jobCardId", t."unitCost", t."notes",
        t."createdById", t."createdAt", t."sourceType", t."sourceId",
        i."name" AS "itemName", i."partNumber", i."unit", jc."jobNumber" AS "jobCardNumber",
        CASE WHEN LOWER(COALESCE(t."vehicleType",''))='truck' THEN tr."licensePlate"
             WHEN LOWER(COALESCE(t."vehicleType",''))='trailer' THEN tl."number"
             ELSE NULL END AS "vehicleLabel"
      FROM "inventory_transactions" t
      JOIN "inventory_items" i ON i."id"=t."itemId"
      LEFT JOIN "workshop_job_cards" jc ON jc."id"=t."jobCardId"
      LEFT JOIN "trucks" tr ON LOWER(COALESCE(t."vehicleType",''))='truck' AND tr."id"=t."vehicleId"
      LEFT JOIN "trailers" tl ON LOWER(COALESCE(t."vehicleType",''))='trailer' AND tl."id"=t."vehicleId"
      ORDER BY t."transactionDate" DESC, t."createdAt" DESC LIMIT 500`)
    return NextResponse.json({ items, transactions })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Inventory request failed'
    return NextResponse.json({ error: message }, { status: message === 'Insufficient permissions' ? 403 : 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRolePermission(request, 'maintenance', 'create')
    await ensureInventorySchema()
    const body = await request.json()
    const now = new Date()
    if (body.action === 'createItem') {
      const name = String(body.name || '').trim()
      if (!name) return NextResponse.json({ error: 'Part name is required' }, { status: 400 })
      const id = `inv_${crypto.randomUUID()}`
      const rows = await db.$queryRawUnsafe<any[]>(`
        INSERT INTO "inventory_items" ("id","name","partNumber","category","unit","oilGrade","reorderLevel")
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        RETURNING "id","name","partNumber","category","unit","oilGrade","reorderLevel","createdAt","updatedAt"`,
        id, name, nullableText(body.partNumber || null), body.category || 'GENERAL', body.unit || 'pcs',
        nullableText(body.oilGrade || null), Math.max(0, Number(body.reorderLevel) || 0))
      return NextResponse.json({ item: rows[0] }, { status: 201 })
    }
    if (body.action === 'updateItem') {
      const itemId = String(body.itemId || '').trim()
      const name = String(body.name || '').trim()
      const partNumber = String(body.partNumber || '').trim() || null
      const category = String(body.category || 'GENERAL').trim()
      const unit = String(body.unit || 'pcs').trim()
      const oilGrade = String(body.oilGrade || '').trim() || null
      const reorderLevel = Number(body.reorderLevel)
      if (!itemId || !name || !category || !unit || !Number.isFinite(reorderLevel) || reorderLevel < 0)
        return NextResponse.json({ error: 'Enter a part name, category, unit and valid reorder level' }, { status: 400 })
      const rows = await db.$queryRawUnsafe<any[]>(`
        UPDATE "inventory_items"
        SET "name"=$2,"partNumber"=$3,"category"=$4,"unit"=$5,"oilGrade"=$6,"reorderLevel"=$7,"updatedAt"=$8::timestamp(3)
        WHERE "id"=$1 RETURNING "id","name","partNumber","category","unit","oilGrade","reorderLevel","createdAt","updatedAt"
      `, itemId, name, nullableText(partNumber), category, unit, nullableText(oilGrade), reorderLevel, now.toISOString())
      if (!rows.length) return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
      return NextResponse.json({ item: rows[0] })
    }
    if (body.action === 'setReorderLevel') {
      const itemId = String(body.itemId || '')
      const reorderLevel = Number(body.reorderLevel)
      if (!itemId || !Number.isFinite(reorderLevel) || reorderLevel < 0)
        return NextResponse.json({ error: 'Select an item and enter a valid reorder level of zero or more' }, { status: 400 })
      const rows = await db.$queryRawUnsafe<any[]>(`
        UPDATE "inventory_items" SET "reorderLevel"=$2, "updatedAt"=$3::timestamp(3)
        WHERE "id"=$1 RETURNING "id","reorderLevel"`, itemId, reorderLevel, now.toISOString())
      if (!rows.length) return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
      return NextResponse.json({ item: rows[0] })
    }
    if (body.action === 'setCurrentStock') {
      const itemId = String(body.itemId || '')
      const targetQty = Number(body.quantity)
      if (!itemId || !Number.isFinite(targetQty) || targetQty < 0)
        return NextResponse.json({ error: 'Select an item and enter a valid stock quantity of zero or more' }, { status: 400 })
      const adjusted = await db.$transaction(async tx => {
        const item = await tx.$queryRawUnsafe<any[]>(`SELECT "id" FROM "inventory_items" WHERE "id"=$1 FOR UPDATE`, itemId)
        if (!item.length) throw new Error('Inventory item not found')
        const balance = await tx.$queryRawUnsafe<any[]>(`
          SELECT COALESCE(SUM(CASE WHEN "type" IN ('OPENING','PURCHASE','CUSTOMER_RETURN','ADJUSTMENT_IN') THEN "quantity" WHEN "type" IN ('ISSUE','SUPPLIER_RETURN','ADJUSTMENT_OUT') THEN -"quantity" ELSE 0 END),0)::float AS qty
          FROM "inventory_transactions" WHERE "itemId"=$1`, itemId)
        const currentQty = Number(balance[0]?.qty || 0)
        const delta = targetQty - currentQty
        if (Math.abs(delta) < 0.000001) return { changed: false, quantity: currentQty }
        await tx.$executeRawUnsafe(`
          INSERT INTO "inventory_transactions"
          ("id","itemId","type","quantity","transactionDate","reference","notes","createdById")
          VALUES ($1,$2,$3,$4,$5::timestamp(3),$6,$7,$8)`,
          `itx_${crypto.randomUUID()}`, itemId, delta > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
          Math.abs(delta), now.toISOString(), 'Manual stock correction',
          `Physical stock count correction: changed from ${currentQty} to ${targetQty}`, user.id)
        return { changed: true, quantity: targetQty }
      })
      return NextResponse.json({ adjustment: adjusted })
    }
    const allowed = ['OPENING','PURCHASE','ISSUE','CUSTOMER_RETURN','SUPPLIER_RETURN','ADJUSTMENT_IN','ADJUSTMENT_OUT']
    const type = String(body.type || '')
    const quantity = Number(body.quantity)
    const suppliedUnitCost = body.unitCost == null ? null : Number(body.unitCost)
    if (!body.itemId || !allowed.includes(type) || !Number.isFinite(quantity) || quantity <= 0)
      return NextResponse.json({ error: 'Select a part, valid transaction type, and quantity greater than zero' }, { status: 400 })
    if (suppliedUnitCost !== null && (!Number.isFinite(suppliedUnitCost) || suppliedUnitCost < 0))
      return NextResponse.json({ error: 'Unit cost must be a non-negative number' }, { status: 400 })
    const transactionDate = body.transactionDate ? new Date(body.transactionDate) : now
    if (Number.isNaN(transactionDate.getTime())) return NextResponse.json({ error: 'Invalid transaction date' }, { status: 400 })
    const id = `itx_${crypto.randomUUID()}`
    const created = await db.$transaction(async tx => {
      const normalizedVehicleType = String(body.vehicleType || '').toLowerCase()
      const vehicleId = typeof body.vehicleId === 'string' ? body.vehicleId.trim() : ''
      // Spare-part issues are attached to the vehicle's central open Job Card.
      if (type === 'ISSUE') {
        if (!vehicleId || !['truck', 'trailer'].includes(normalizedVehicleType))
          throw new Error('Select a valid truck or trailer for this issue')
        const vehicle = normalizedVehicleType === 'truck'
          ? await tx.truck.findFirst({ where: { id: vehicleId, isDeleted: false, status: { not: 'INACTIVE' } }, select: { id: true } })
          : await tx.trailer.findFirst({ where: { id: vehicleId, isDeleted: false }, select: { id: true } })
        if (!vehicle) throw new Error('Selected vehicle not found or inactive')
      }
      // Stock receipts and adjustments stay in Inventory; vehicle issues link to a Job Card.
      const item = await tx.$queryRawUnsafe<any[]>(`SELECT "id","name","unit" FROM "inventory_items" WHERE "id"=$1 FOR UPDATE`, body.itemId)
      if (!item.length) throw new Error('Inventory item not found')
      const jobCardId = type === 'ISSUE'
        ? await getOrCreateOpenJobCard(tx, {
            vehicleType: normalizedVehicleType as 'truck' | 'trailer',
            vehicleId
          }, {
            eventAt: transactionDate,
            driverName: typeof body.driverName === 'string' ? body.driverName : null,
            userId: user.id,
            serviceType: 'SPARE PARTS',
            reportedIssue: body.notes || ('Spare part issued: ' + item[0].name),
            creationSource: 'SPARE_PARTS'
          })
        : null
      let resolvedUnitCost = suppliedUnitCost
      if (type === 'ISSUE' && resolvedUnitCost === null) {
        const recentCost = await tx.$queryRawUnsafe<any[]>(`SELECT "unitCost" FROM "inventory_transactions"
          WHERE "itemId"=$1 AND "type" IN ('PURCHASE','OPENING') AND "unitCost" IS NOT NULL
          ORDER BY "transactionDate" DESC,"createdAt" DESC LIMIT 1`, body.itemId)
        resolvedUnitCost = recentCost.length ? Number(recentCost[0].unitCost) : 0
      }
      const balance = await tx.$queryRawUnsafe<any[]>(`
        SELECT COALESCE(SUM(CASE WHEN "type" IN ('OPENING','PURCHASE','CUSTOMER_RETURN','ADJUSTMENT_IN') THEN "quantity" WHEN "type" IN ('ISSUE','SUPPLIER_RETURN','ADJUSTMENT_OUT') THEN -"quantity" ELSE 0 END),0)::float AS qty
        FROM "inventory_transactions" WHERE "itemId"=$1`, body.itemId)
      const delta = ['ISSUE','SUPPLIER_RETURN','ADJUSTMENT_OUT'].includes(type) ? -quantity : quantity
      if (Number(balance[0]?.qty || 0) + delta < -0.000001) throw new Error('Insufficient stock for this transaction')
      const inserted = await tx.$queryRawUnsafe<any[]>(`
        INSERT INTO "inventory_transactions"
        ("id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","createdById","sourceType","sourceId")
        VALUES ($1,$2,$3,$4,$5::timestamp(3),$6,$7,$8,$9,$10,$11,$12,$13,$14)
        RETURNING "id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","createdById","sourceType","sourceId","createdAt"`,
        id, body.itemId, type, quantity, transactionDate.toISOString(), nullableText(body.reference || null),
        nullableText(normalizedVehicleType || (body.vehicleType ? String(body.vehicleType).toLowerCase() : null) || null), nullableText(vehicleId || body.vehicleId || null),
        nullableText(jobCardId), nullableFloat(resolvedUnitCost), nullableText(body.notes || null), user.id,
        nullableText(type === 'ISSUE' ? 'SPARE_PARTS' : null), nullableText(type === 'ISSUE' ? id : null))
      if (type === 'ISSUE' && jobCardId) {
        const card = await tx.workshopJobCard.findUnique({ where: { id: jobCardId } })
        if (!card) throw new Error('Job Card could not be found after linking spare-parts issue')
        const items = Array.isArray(card.items) ? card.items as any[] : []
        const lineCost = quantity * Number(resolvedUnitCost || 0)
        await tx.workshopJobCard.update({
          where: { id: jobCardId },
          data: {
            items: [...items, {
              type: 'PART', description: item[0].name, quantity,
              inventoryItemId: body.itemId, unitCost: resolvedUnitCost,
              remarks: body.notes || body.reference || 'Issued from Spare Parts',
              sourceId: id, sourceType: 'SPARE_PARTS'
            }],
            partsCost: Number(card.partsCost || 0) + lineCost,
            totalCost: Number(card.totalCost || 0) + lineCost
          }
        })
      }
      return inserted
    })
    return NextResponse.json({ transaction: created[0] }, { status: 201 })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to save inventory transaction'
    const status = message === 'Insufficient stock for this transaction' ? 409 : message === 'Inventory item not found' || message === 'Selected vehicle not found or inactive' || message === 'Selected vehicle was not found or inactive' ? 404 : message === 'Selected job card does not belong to this vehicle' || message === 'Selected job card is not open' || message === 'Select a valid vehicle type for this job-card issue' || message === 'Select a valid truck or trailer for this issue' ? 400 : message === 'Selected job card not found' ? 404 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ error: message }, { status })
  }
}


export async function PATCH(request: NextRequest) {
  try {
    const user = await requireRolePermission(request, 'maintenance', 'update')
    await ensureInventorySchema()
    const body = await request.json()
    if (body.action === 'updateItem') {
      const itemId = String(body.itemId || '').trim()
      const name = String(body.name || '').trim()
      const partNumber = String(body.partNumber || '').trim() || null
      const category = String(body.category || 'GENERAL').trim()
      const unit = String(body.unit || 'pcs').trim()
      const oilGrade = String(body.oilGrade || '').trim() || null
      const reorderLevel = Number(body.reorderLevel)
      if (!itemId || !name || !category || !unit || !Number.isFinite(reorderLevel) || reorderLevel < 0)
        return NextResponse.json({ error: 'Enter a part name, category, unit and valid reorder level' }, { status: 400 })
      const rows = await db.$queryRawUnsafe<any[]>(`
        UPDATE "inventory_items"
        SET "name"=$2,"partNumber"=$3,"category"=$4,"unit"=$5,"oilGrade"=$6,"reorderLevel"=$7,"updatedAt"=$8::timestamp(3)
        WHERE "id"=$1 RETURNING "id","name","partNumber","category","unit","oilGrade","reorderLevel","createdAt","updatedAt"
      `, itemId, name, nullableText(partNumber), category, unit, nullableText(oilGrade), reorderLevel, new Date().toISOString())
      if (!rows.length) return NextResponse.json({ error: 'Inventory item not found' }, { status: 404 })
      return NextResponse.json({ item: rows[0], updatedBy: user.id })
    }
    if (body.action === 'returnIssue') {
      const transactionId = String(body.transactionId || '').trim()
      if (!transactionId) return NextResponse.json({ error: 'Select an issued transaction to return' }, { status: 400 })
      const result = await db.$transaction(async tx => {
        const rows = await tx.$queryRawUnsafe<any[]>(`
          SELECT "id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","sourceType","sourceId"
          FROM "inventory_transactions" WHERE "id"=$1 FOR UPDATE`, transactionId)
        const issue = rows[0]
        if (!issue) throw new Error('Inventory transaction not found')
        if (issue.type !== 'ISSUE') throw new Error('Only issued spare-part transactions can be returned')
        if (issue.sourceType === 'OIL_CHANGE') throw new Error('Oil-change issues must be corrected from the oil-change record')
        if (issue.sourceType && issue.sourceType !== 'SPARE_PARTS') throw new Error('This issue belongs to another workflow and cannot be returned here')
        const prior = await tx.$queryRawUnsafe<any[]>(`
          SELECT "id" FROM "inventory_transactions"
          WHERE "sourceType"='ISSUE_REVERSAL' AND "sourceId"=$1 LIMIT 1`, transactionId)
        if (prior.length) return { alreadyReturned: true, reversalId: prior[0].id }
        await tx.$queryRawUnsafe<any[]>(`SELECT "id" FROM "inventory_items" WHERE "id"=$1 FOR UPDATE`, String(issue.itemId))
        if (issue.jobCardId) {
          const card = await tx.workshopJobCard.findUnique({ where: { id: String(issue.jobCardId) } })
          if (card) {
            const lines = Array.isArray(card.items) ? [...card.items as any[]] : []
            const matches = lines.map((line, index) => ({ line, index })).filter(({ line }) =>
              line?.sourceId === (issue.sourceId || issue.id) ||
              (!issue.sourceId && line?.type === 'PART' && line?.inventoryItemId === issue.itemId && Number(line?.quantity) === Number(issue.quantity)))
            if (matches.length > 1) throw new Error('Multiple matching Job Card part lines exist. Correct the Job Card manually before returning this issue.')
            const matched = matches[0]?.line
            if (matched) {
              const lineCost = Number(matched.quantity || 0) * Number(matched.unitCost || 0)
              const nextLines = lines.filter((_, index) => index !== matches[0].index)
              await tx.workshopJobCard.update({ where: { id: card.id }, data: {
                items: nextLines,
                partsCost: Math.max(0, Number(card.partsCost || 0) - lineCost),
                totalCost: Math.max(0, Number(card.totalCost || 0) - lineCost)
              } })
            }
          }
        }
        const reversalId = `itx_${crypto.randomUUID()}`
        const inserted = await tx.$queryRawUnsafe<any[]>(`
          INSERT INTO "inventory_transactions"
          ("id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","createdById","sourceType","sourceId")
          VALUES ($1,$2,'CUSTOMER_RETURN',$3,$4::timestamp(3),$5,$6,$7,$8,$9,$10,$11,'ISSUE_REVERSAL',$12)
          RETURNING "id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","sourceType","sourceId"`,
          reversalId, issue.itemId, Number(issue.quantity), new Date().toISOString(),
          `Return for issue ${transactionId}`, nullableText(issue.vehicleType), nullableText(issue.vehicleId),
          nullableText(issue.jobCardId), nullableFloat(issue.unitCost), `Duplicate/incorrect issue reversed: ${transactionId}`, user.id, transactionId)
        return { alreadyReturned: false, reversal: inserted[0] }
      }, { timeout: 30000, maxWait: 10000 })
      return NextResponse.json({ result })
    }
    if (body.action !== 'updateIssue')
      return NextResponse.json({ error: 'Unsupported inventory update' }, { status: 400 })

    const transactionId = String(body.transactionId || '').trim()
    const itemId = String(body.itemId || '').trim()
    const vehicleType = String(body.vehicleType || '').toLowerCase()
    const vehicleId = String(body.vehicleId || '').trim()
    const quantity = Number(body.quantity)
    const unitCost = body.unitCost === '' || body.unitCost == null ? null : Number(body.unitCost)
    let resolvedUnitCost = unitCost
    const transactionDate = body.transactionDate ? new Date(body.transactionDate) : new Date()
    if (!transactionId || !itemId || !Number.isFinite(quantity) || quantity <= 0 ||
        !['truck', 'trailer'].includes(vehicleType) || !vehicleId ||
        Number.isNaN(transactionDate.getTime()) ||
        (unitCost !== null && (!Number.isFinite(unitCost) || unitCost < 0)))
      return NextResponse.json({ error: 'Enter a part, valid quantity, date, cost and destination vehicle' }, { status: 400 })

    const result = await db.$transaction(async tx => {
      const rows = await tx.$queryRawUnsafe<any[]>(`
        SELECT "id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","createdById","sourceType","sourceId","createdAt"
        FROM "inventory_transactions" WHERE "id"=$1 FOR UPDATE`, transactionId)
      const old = rows[0]
      if (!old) throw new Error('Inventory transaction not found')
      if (old.type !== 'ISSUE') throw new Error('Only issued-part transactions can be edited')

      // Serialize stock corrections against both the original and corrected
      // item. Use a stable lock order to avoid deadlocks when two issues swap parts.
      const stockItemIds = [...new Set([String(old.itemId), itemId])].sort()
      for (const stockItemId of stockItemIds) {
        await tx.$queryRawUnsafe<any[]>(
          `SELECT "id" FROM "inventory_items" WHERE "id"=$1 FOR UPDATE`,
          stockItemId
        )
      }
      const [item, vehicle] = await Promise.all([
        tx.$queryRawUnsafe<any[]>(`SELECT "id","name" FROM "inventory_items" WHERE "id"=$1`, itemId),
        vehicleType === 'truck'
          ? tx.truck.findFirst({ where: { id: vehicleId, isDeleted: false, status: { not: 'INACTIVE' } }, select: { id: true } })
          : tx.trailer.findFirst({ where: { id: vehicleId, isDeleted: false }, select: { id: true } })
      ])
      if (!item.length) throw new Error('Inventory item not found')
      if (!vehicle) throw new Error('Selected vehicle not found or inactive')
      if (old.sourceType && !['OIL_CHANGE', 'SPARE_PARTS'].includes(old.sourceType))
        throw new Error('This issue belongs to a source workflow that does not support direct editing yet')

      // Check the resulting balance while excluding this issue. This permits
      // correcting an issue without temporarily double-counting its old quantity.
      const balance = await tx.$queryRawUnsafe<any[]>(`
        SELECT COALESCE(SUM(CASE WHEN "type" IN ('OPENING','PURCHASE','CUSTOMER_RETURN','ADJUSTMENT_IN') THEN "quantity"
          WHEN "type" IN ('ISSUE','SUPPLIER_RETURN','ADJUSTMENT_OUT') THEN -"quantity" ELSE 0 END),0)::float AS qty
        FROM "inventory_transactions" WHERE "itemId"=$1 AND "id"<>$2`,
        itemId, transactionId)
      if (Number(balance[0]?.qty || 0) + 0.000001 < quantity)
        throw new Error('Insufficient stock for the corrected issue')

      let resolvedJobCardId: string | null = old.jobCardId ? String(old.jobCardId) : null
      if (old.sourceType !== 'OIL_CHANGE') {
        let card = resolvedJobCardId ? await tx.workshopJobCard.findUnique({ where: { id: resolvedJobCardId } }) : null
        if (card) {
          const cardVehicleMatches = vehicleType === 'truck' ? card.truckId === vehicleId : card.trailerId === vehicleId
          if (!cardVehicleMatches) throw new Error('This issue is linked to a Job Card for another vehicle. Reverse it and create a new issue for the correct vehicle.')
        } else if (!resolvedJobCardId) {
          // Prefer an exact same-vehicle, same-day historical register card before
          // falling back to the current open-card workflow. Never guess across dates.
          const vehicleColumn = vehicleType === 'truck' ? 'truckId' : 'trailerId'
          const exactDateCards = await tx.$queryRawUnsafe<any[]>(`SELECT "id" FROM "workshop_job_cards" WHERE "${vehicleColumn}"=$1 AND "serviceDate"::date=$2::date ORDER BY CASE WHEN "status"='COMPLETED' THEN 0 ELSE 1 END, "createdAt" DESC LIMIT 2`, vehicleId, transactionDate.toISOString())
          if (exactDateCards.length > 1) throw new Error('Multiple same-day Job Cards exist for this vehicle. Select the correct Job Card before editing this issue.')
          resolvedJobCardId = exactDateCards[0]?.id || await getOrCreateOpenJobCard(tx, { vehicleType: vehicleType as 'truck' | 'trailer', vehicleId }, { eventAt: transactionDate, userId: user.id, serviceType: 'SPARE PARTS', reportedIssue: body.notes || ('Spare part issued: ' + item[0].name), creationSource: 'SPARE_PARTS' })
          card = await tx.workshopJobCard.findUnique({ where: { id: resolvedJobCardId } })
        }
        if (!card) throw new Error('Linked Workshop Job Card was not found')
        const lines = Array.isArray(card.items) ? [...card.items as any[]] : []
        const matches = lines.map((line, index) => ({ line, index })).filter(({ line }) => old.sourceId ? line?.sourceId === old.sourceId : line?.type === 'PART' && line?.inventoryItemId === old.itemId)
        if (matches.length > 1) throw new Error('The linked Job Card has multiple lines for this issue. Edit the part line in the Job Card instead.')
        const oldLine = matches[0]?.line
        const oldLineCost = oldLine ? Number(oldLine.quantity || 0) * Number(oldLine.unitCost || 0) : 0
        const nextUnitCost = unitCost ?? Number(oldLine?.unitCost ?? old.unitCost ?? 0)
        resolvedUnitCost = nextUnitCost
        const nextLineCost = quantity * nextUnitCost
        const nextLine = { ...(oldLine || {}), type: 'PART', inventoryItemId: itemId, description: item[0].name, quantity, unitCost: nextUnitCost, remarks: body.notes ? String(body.notes).trim() : (body.reference ? String(body.reference).trim() : 'Issued from Spare Parts'), sourceId: old.sourceId || transactionId, sourceType: old.sourceType || 'SPARE_PARTS' }
        const nextLines = matches.length ? lines.map((line, index) => index === matches[0].index ? nextLine : line) : [...lines, nextLine]
        await tx.workshopJobCard.update({ where: { id: card.id }, data: { items: nextLines, partsCost: Math.max(0, Number(card.partsCost || 0) - oldLineCost + nextLineCost), totalCost: Math.max(0, Number(card.totalCost || 0) - oldLineCost + nextLineCost) } })
      }

      if (old.sourceType === 'OIL_CHANGE') {
        if (vehicleType !== 'truck') throw new Error('Oil-change inventory issues must remain assigned to a truck')
        const source = await tx.maintenanceRecord.findFirst({
          where: { id: String(old.sourceId || ''), isDeleted: false, isOilChange: true },
          select: { id: true }
        })
        if (!source) throw new Error('Linked oil-change record was not found')
        await tx.maintenanceRecord.update({
          where: { id: source.id },
          data: { truckId: vehicleId, datePerformed: transactionDate, oilQuantityLiters: quantity }
        })
      }

      const updated = await tx.$queryRawUnsafe<any[]>(`
        UPDATE "inventory_transactions"
        SET "itemId"=$2,"quantity"=$3,"transactionDate"=$4::timestamp(3),"reference"=$5,
            "vehicleType"=$6,"vehicleId"=$7,"unitCost"=$8,"notes"=$9,"jobCardId"=$10
        WHERE "id"=$1 RETURNING "id","itemId","type","quantity","transactionDate","reference","vehicleType","vehicleId","jobCardId","unitCost","notes","createdById","sourceType","sourceId","createdAt"`,
        transactionId, itemId, quantity, transactionDate.toISOString(),
        nullableText(body.reference ? String(body.reference).trim() : null),
        vehicleType, vehicleId, nullableFloat(resolvedUnitCost),
        nullableText(body.notes ? String(body.notes).trim() : null), nullableText(resolvedJobCardId))
      return updated[0]
    }, { timeout: 30000, maxWait: 10000 })
    return NextResponse.json({ transaction: result, updatedBy: user.id })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to update issued part'
    const status = message === 'Insufficient permissions' ? 403
      : message === 'Inventory transaction not found' || message === 'Inventory item not found' ||
        message === 'Selected vehicle not found or inactive' || message.includes('record was not found') ? 404
      : message.includes('Only issued-part') || message.includes('Enter a part') ||
        message.includes('does not support') || message.includes('multiple or missing') ||
        message.includes('must remain assigned') || message.includes('another vehicle') || message.includes('Multiple same-day Job Cards') || message.includes('multiple lines for this issue') ? 400
      : message.includes('Insufficient stock') ? 409 : 500
    return NextResponse.json({ error: message }, { status })
  }
}
