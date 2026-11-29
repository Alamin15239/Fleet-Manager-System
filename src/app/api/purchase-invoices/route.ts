import { NextRequest, NextResponse } from 'next/server'
import { Prisma, PurchaseExpenseCategory } from '@/lib/prisma-compat'
import { randomUUID } from 'crypto'
import { db } from '@/lib/db'
import { requireRolePermission } from '@/lib/permission-middleware'
import { trackAPIActivity } from '@/lib/activity-middleware'

const categories = new Set(Object.values(PurchaseExpenseCategory))

async function ensureInventoryInvoiceColumns() {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "inventory_items" (
      "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "partNumber" TEXT,
      "category" TEXT NOT NULL DEFAULT 'GENERAL', "unit" TEXT NOT NULL DEFAULT 'pcs',
      "oilGrade" TEXT, "reorderLevel" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`)
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "inventory_transactions" (
      "id" TEXT PRIMARY KEY, "itemId" TEXT NOT NULL REFERENCES "inventory_items"("id") ON DELETE RESTRICT,
      "type" TEXT NOT NULL, "quantity" DOUBLE PRECISION NOT NULL,
      "transactionDate" TIMESTAMP(3) NOT NULL, "reference" TEXT,
      "vehicleType" TEXT, "vehicleId" TEXT, "jobCardId" TEXT,
      "unitCost" DOUBLE PRECISION, "notes" TEXT, "createdById" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "sourceType" TEXT, "sourceId" TEXT
    )`)
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_partNumber_key" ON "inventory_items"("partNumber") WHERE "partNumber" IS NOT NULL`)
  await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "inventory_transactions_itemId_date_idx" ON "inventory_transactions"("itemId","transactionDate" DESC)`)
  await db.$executeRawUnsafe(`ALTER TABLE "inventory_transactions" ADD COLUMN IF NOT EXISTS "sourceType" TEXT`)
  await db.$executeRawUnsafe(`ALTER TABLE "inventory_transactions" ADD COLUMN IF NOT EXISTS "sourceId" TEXT`)
  await db.$executeRawUnsafe(`ALTER TABLE "purchase_invoice_lines" ADD COLUMN IF NOT EXISTS "inventoryItemId" TEXT`)
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "inventory_transactions_source_type_key" ON "inventory_transactions"("sourceType","sourceId","type") WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL`)
}

function asNumber(value: unknown) {
  if (value === null || value === undefined) return 0
  return Number(value)
}

function decimalFromCents(cents: number) {
  return new Prisma.Decimal((cents / 100).toFixed(2))
}

function serializeInvoice(invoice: any) {
  return {
    ...invoice,
    vatRate: asNumber(invoice.vatRate),
    subtotal: asNumber(invoice.subtotal),
    vatTotal: asNumber(invoice.vatTotal),
    grandTotal: asNumber(invoice.grandTotal),
    lines: invoice.lines.map((line: any) => ({
      ...line,
      quantity: asNumber(line.quantity),
      unitPrice: asNumber(line.unitPrice),
      netAmount: asNumber(line.netAmount),
      vatAmount: asNumber(line.vatAmount),
      totalAmount: asNumber(line.totalAmount),
    })),
  }
}

export async function GET(request: NextRequest) {
  try {
    await requireRolePermission(request, 'purchase-invoices', 'read')

    // This is a read-only ledger screen. Use explicit SQL projections rather
    // than nested Prisma relation includes so a single relation-contract
    // mismatch cannot blank the entire accounts workspace.
    const [
      invoiceRows, lineRows, vendors, trucks, trailers, accounts, balances,
      totalsRows, companyRows, inventoryItems
    ] = await Promise.all([
      db.$queryRawUnsafe<any[]>(`
        SELECT
          pi."id", pi."internalNumber", pi."vendorInvoiceNumber", pi."vendorId",
          pi."invoiceDate", pi."dueDate", pi."isVatInvoice", pi."pricesIncludeVat",
          pi."vatRate", pi."subtotal", pi."vatTotal", pi."grandTotal", pi."notes",
          pi."status", pi."createdById", pi."createdAt", pi."updatedAt",
          v."id" AS "vendor_id", v."name" AS "vendor_name",
          v."vatRegistration" AS "vendor_vatRegistration", v."phone" AS "vendor_phone",
          v."email" AS "vendor_email", v."address" AS "vendor_address",
          v."notes" AS "vendor_notes", v."isActive" AS "vendor_isActive"
        FROM "purchase_invoices" pi
        LEFT JOIN "vendors" v ON v."id" = pi."vendorId"
        ORDER BY pi."invoiceDate" DESC, pi."createdAt" DESC
        LIMIT 500
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT
          pil."id", pil."invoiceId", pil."lineNumber", pil."category",
          pil."description", pil."quantity", pil."unitPrice", pil."netAmount",
          pil."vatAmount", pil."totalAmount", pil."truckId", pil."trailerId",
          pil."inventoryItemId",
          tr."id" AS "truck_id", tr."licensePlate" AS "truck_licensePlate",
          tr."make" AS "truck_make", tr."model" AS "truck_model", tr."year" AS "truck_year",
          tl."id" AS "trailer_id", tl."number" AS "trailer_number"
        FROM "purchase_invoice_lines" pil
        LEFT JOIN "trucks" tr ON tr."id" = pil."truckId"
        LEFT JOIN "trailers" tl ON tl."id" = pil."trailerId"
        ORDER BY pil."invoiceId" ASC, pil."lineNumber" ASC
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "id","name","vatRegistration","phone","email","address","notes","isActive","createdAt","updatedAt"
        FROM "vendors" ORDER BY "name" ASC
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "id","licensePlate","make","model","year"
        FROM "trucks" WHERE "isDeleted"=false ORDER BY "licensePlate" ASC
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "id","number" FROM "trailers"
        WHERE "isDeleted"=false ORDER BY "number" ASC
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "id","code","name","type","truckId","trailerId","vendorId","isActive"
        FROM "fleet_ledger_accounts" WHERE "isActive"=true
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "accountId", COALESCE(SUM("debit"),0) AS "debit",
          COALESCE(SUM("credit"),0) AS "credit"
        FROM "purchase_journal_lines" GROUP BY "accountId"
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT COUNT(*) FILTER (WHERE "status"='POSTED')::int AS "invoiceCount",
          COALESCE(SUM("subtotal") FILTER (WHERE "status"='POSTED'),0) AS "subtotal",
          COALESCE(SUM("vatTotal") FILTER (WHERE "status"='POSTED'),0) AS "vatTotal",
          COALESCE(SUM("grandTotal") FILTER (WHERE "status"='POSTED'),0) AS "payableTotal"
        FROM "purchase_invoices"
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "companyName","companyAddress","companyPhone","companyEmail"
        FROM "settings" ORDER BY "createdAt" ASC LIMIT 1
      `),
      db.$queryRawUnsafe<any[]>(`
        SELECT "id","name","partNumber","category","unit","oilGrade"
        FROM "inventory_items" ORDER BY "name" ASC
      `)
    ])

    const linesByInvoice = new Map<string, any[]>()
    for (const row of lineRows) {
      const line = {
        id: row.id, invoiceId: row.invoiceId, lineNumber: row.lineNumber,
        category: row.category, description: row.description, quantity: row.quantity,
        unitPrice: row.unitPrice, netAmount: row.netAmount, vatAmount: row.vatAmount,
        totalAmount: row.totalAmount, truckId: row.truckId, trailerId: row.trailerId,
        inventoryItemId: row.inventoryItemId,
        truck: row.truck_id ? {
          id: row.truck_id, licensePlate: row.truck_licensePlate,
          make: row.truck_make, model: row.truck_model, year: row.truck_year
        } : null,
        trailer: row.trailer_id ? { id: row.trailer_id, number: row.trailer_number } : null
      }
      const current = linesByInvoice.get(String(row.invoiceId)) || []
      current.push(line)
      linesByInvoice.set(String(row.invoiceId), current)
    }

    const invoices = invoiceRows.map((row: any) => ({
      id: row.id, internalNumber: row.internalNumber,
      vendorInvoiceNumber: row.vendorInvoiceNumber, vendorId: row.vendorId,
      invoiceDate: row.invoiceDate, dueDate: row.dueDate,
      isVatInvoice: row.isVatInvoice, pricesIncludeVat: row.pricesIncludeVat,
      vatRate: row.vatRate, subtotal: row.subtotal, vatTotal: row.vatTotal,
      grandTotal: row.grandTotal, notes: row.notes, status: row.status,
      createdById: row.createdById, createdAt: row.createdAt, updatedAt: row.updatedAt,
      vendor: row.vendor_id ? {
        id: row.vendor_id, name: row.vendor_name,
        vatRegistration: row.vendor_vatRegistration, phone: row.vendor_phone,
        email: row.vendor_email, address: row.vendor_address,
        notes: row.vendor_notes, isActive: row.vendor_isActive
      } : null,
      lines: linesByInvoice.get(String(row.id)) || []
    }))

    const balanceByAccount = new Map(balances.map((row: any) => [row.accountId, {
      debit: asNumber(row.debit), credit: asNumber(row.credit)
    }]))
    const accountByTruck = new Map(accounts.filter((account: any) => account.truckId).map((account: any) => [account.truckId, account]))
    const accountByTrailer = new Map(accounts.filter((account: any) => account.trailerId).map((account: any) => [account.trailerId, account]))
    const accountByVendor = new Map(accounts.filter((account: any) => account.vendorId).map((account: any) => [account.vendorId, account]))
    const accountBalance = (accountId?: string | null, natural: 'debit' | 'credit' = 'debit') => {
      if (!accountId) return 0
      const balance = balanceByAccount.get(accountId) as any
      return balance ? Math.max(0, natural === 'debit' ? balance.debit - balance.credit : balance.credit - balance.debit) : 0
    }

    const vehicleAccounts = [
      ...trucks.map((truck: any) => {
        const account: any = accountByTruck.get(truck.id)
        return { id: account?.id || null, assetType: 'TRUCK', assetId: truck.id,
          label: `${truck.licensePlate} · ${truck.make} ${truck.model}`.trim(),
          code: account?.code || `TRK-${truck.id}`, balance: accountBalance(account?.id) }
      }),
      ...trailers.map((trailer: any) => {
        const account: any = accountByTrailer.get(trailer.id)
        return { id: account?.id || null, assetType: 'TRAILER', assetId: trailer.id,
          label: `Trailer ${trailer.number}`, code: account?.code || `TRL-${trailer.id}`,
          balance: accountBalance(account?.id) }
      })
    ]
    const vendorAccounts = vendors.map((vendor: any) => {
      const account: any = accountByVendor.get(vendor.id)
      return { id: account?.id || null, vendorId: vendor.id, label: vendor.name,
        code: account?.code || `AP-${vendor.id}`, active: vendor.isActive,
        balance: accountBalance(account?.id, 'credit') }
    })
    const inputVatAccount = accounts.find((account: any) => account.type === 'INPUT_VAT')
    const totals = totalsRows[0] || {}

    return NextResponse.json({
      success: true,
      company: companyRows[0] || null,
      invoices: invoices.map(serializeInvoice),
      vendors, inventoryItems, trucks, trailers, vehicleAccounts, vendorAccounts,
      inputVatBalance: accountBalance(inputVatAccount?.id),
      summary: {
        invoiceCount: asNumber(totals.invoiceCount),
        subtotal: asNumber(totals.subtotal),
        vatTotal: asNumber(totals.vatTotal),
        payableTotal: asNumber(totals.payableTotal)
      }
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Purchase invoice list API failed:', error)
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : 500
    return NextResponse.json({ success: false, error: status === 401 ? 'Authentication required' : status === 403 ? 'Access denied' : 'Failed to load purchase invoices' }, { status })
  }
}
export async function POST(request: NextRequest) {
  try {
    const user = await requireRolePermission(request, 'purchase-invoices', 'create')
    await ensureInventoryInvoiceColumns()
    const body = await request.json()

    const vendorId = typeof body.vendorId === 'string' ? body.vendorId.trim() : ''
    const invoiceDateText = typeof body.invoiceDate === 'string' ? body.invoiceDate : ''
    const invoiceDate = invoiceDateText ? new Date(`${invoiceDateText}T12:00:00.000Z`) : new Date('invalid')
    const dueDate = typeof body.dueDate === 'string' && body.dueDate ? new Date(`${body.dueDate}T12:00:00.000Z`) : null
    const isVatInvoice = body.isVatInvoice === true
    const pricesIncludeVat = body.pricesIncludeVat === true
    const vatRate = isVatInvoice ? Number(body.vatRate ?? 15) : 0
    const rawLines = Array.isArray(body.lines) ? body.lines : []

    if (!vendorId) return NextResponse.json({ error: 'Select a vendor' }, { status: 400 })
    if (Number.isNaN(invoiceDate.getTime())) return NextResponse.json({ error: 'Enter a valid invoice date' }, { status: 400 })
    if (dueDate && Number.isNaN(dueDate.getTime())) return NextResponse.json({ error: 'Enter a valid due date' }, { status: 400 })
    if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) return NextResponse.json({ error: 'VAT rate must be between 0 and 100' }, { status: 400 })
    if (!rawLines.length) return NextResponse.json({ error: 'Add at least one invoice line' }, { status: 400 })

    const calculatedLines = rawLines.map((line: any, index: number) => {
      const category = String(line.category || '') as PurchaseExpenseCategory
      const description = typeof line.description === 'string' ? line.description.trim() : ''
      const rawQuantity = Number(line.quantity)
      const rawUnitPrice = Number(line.unitPrice)
      const quantity = Math.round(rawQuantity * 1000) / 1000
      const unitPrice = Math.round(rawUnitPrice * 10000) / 10000
      const assetType = line.assetType === 'TRAILER' ? 'TRAILER' : line.assetType === 'TRUCK' ? 'TRUCK' : ''
      const assetId = typeof line.assetId === 'string' ? line.assetId.trim() : ''
      const inventoryItemId = typeof line.inventoryItemId === 'string' && line.inventoryItemId.trim() ? line.inventoryItemId.trim() : null
      if (!categories.has(category)) throw new Error(`Line ${index + 1}: select a valid expense category`)
      if (!description) throw new Error(`Line ${index + 1}: enter a description`)
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000000) throw new Error(`Line ${index + 1}: quantity must be greater than zero`)
      if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1000000000) throw new Error(`Line ${index + 1}: enter a valid unit price`)
      if (!assetType || !assetId) throw new Error(`Line ${index + 1}: assign this expense to a truck or trailer`)

      const enteredCents = Math.round((quantity * unitPrice + Number.EPSILON) * 100)
      const netCents = !isVatInvoice ? enteredCents : pricesIncludeVat ? Math.round(enteredCents / (1 + vatRate / 100)) : enteredCents
      const vatCents = !isVatInvoice ? 0 : pricesIncludeVat ? enteredCents - netCents : Math.round(netCents * vatRate / 100)
      const totalCents = netCents + vatCents
      return { category, description, quantity, unitPrice, assetType, assetId, inventoryItemId, lineNumber: index + 1, netCents, vatCents, totalCents }
    })

    const subtotalCents = calculatedLines.reduce((sum: number, line: any) => sum + line.netCents, 0)
    const vatTotalCents = calculatedLines.reduce((sum: number, line: any) => sum + line.vatCents, 0)
    const grandTotalCents = calculatedLines.reduce((sum: number, line: any) => sum + line.totalCents, 0)
    if (grandTotalCents <= 0) return NextResponse.json({ error: 'Invoice total must be greater than zero' }, { status: 400 })

    const result = await db.$transaction(async (tx) => {
      const vendor = await tx.vendor.findUnique({ where: { id: vendorId } })
      if (!vendor || !vendor.isActive) throw new Error('Select an active vendor')

      for (const line of calculatedLines) {
        if (line.inventoryItemId) {
          const inventoryItem = await tx.$queryRawUnsafe<any[]>(`SELECT "id" FROM "inventory_items" WHERE "id"=$1`, line.inventoryItemId)
          if (!inventoryItem.length) throw new Error(`Line ${line.lineNumber}: selected inventory item no longer exists`)
        }
        const asset = line.assetType === 'TRUCK'
          ? await tx.truck.findFirst({ where: { id: line.assetId, isDeleted: false }, select: { id: true } })
          : await tx.trailer.findFirst({ where: { id: line.assetId, isDeleted: false }, select: { id: true } })
        if (!asset) throw new Error(`A selected ${line.assetType.toLowerCase()} no longer exists or is inactive`)
      }

      const invoice = await tx.purchaseInvoice.create({
        data: {
          internalNumber: `PI-${randomUUID().slice(0, 12).toUpperCase()}`,
          vendorInvoiceNumber: typeof body.vendorInvoiceNumber === 'string' && body.vendorInvoiceNumber.trim() ? body.vendorInvoiceNumber.trim() : null,
          vendorId,
          invoiceDate,
          dueDate,
          isVatInvoice,
          pricesIncludeVat,
          vatRate: new Prisma.Decimal(vatRate.toFixed(2)),
          subtotal: decimalFromCents(subtotalCents),
          vatTotal: decimalFromCents(vatTotalCents),
          grandTotal: decimalFromCents(grandTotalCents),
          notes: typeof body.notes === 'string' ? body.notes.trim() || null : null,
          createdById: user.id,
          status: 'POSTED',
          lines: {
            create: calculatedLines.map((line: any) => ({
              lineNumber: line.lineNumber,
              category: line.category,
              description: line.description,
              quantity: new Prisma.Decimal(line.quantity.toFixed(3)),
              unitPrice: new Prisma.Decimal(line.unitPrice.toFixed(4)),
              netAmount: decimalFromCents(line.netCents),
              vatAmount: decimalFromCents(line.vatCents),
              totalAmount: decimalFromCents(line.totalCents),
              inventoryItemId: line.inventoryItemId,
              ...(line.assetType === 'TRUCK' ? { truckId: line.assetId } : { trailerId: line.assetId }),
            })),
          },
        },
        include: { lines: true },
      })

      // A linked invoice line posts one stock receipt in the same database transaction.
      for (let index = 0; index < invoice.lines.length; index++) {
        const savedLine = invoice.lines[index]
        const sourceLine = calculatedLines[index]
        if (!sourceLine.inventoryItemId) continue
        await tx.$executeRawUnsafe(`
          INSERT INTO "inventory_transactions"
          ("id","itemId","type","quantity","transactionDate","reference","unitCost","notes","createdById","sourceType","sourceId")
          VALUES ($1,$2,'PURCHASE',$3,$4,$5,$6,$7,$8,'PURCHASE_INVOICE',$9)
          ON CONFLICT ("sourceType","sourceId","type") WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL DO NOTHING
        `,
          `itx_${randomUUID()}`, sourceLine.inventoryItemId, sourceLine.quantity, invoiceDate,
          invoice.internalNumber, sourceLine.netCents / 100 / sourceLine.quantity,
          `Stock received from invoice ${invoice.internalNumber}`, user.id, savedLine.id)
      }

      const vendorAccount = await tx.fleetLedgerAccount.upsert({
        where: { vendorId },
        create: { code: `AP-${vendor.id}`, name: `Accounts payable · ${vendor.name}`, type: 'VENDOR_PAYABLE', vendorId },
        update: { name: `Accounts payable · ${vendor.name}`, isActive: true },
      })
      const journalLines: Prisma.PurchaseJournalLineCreateWithoutEntryInput[] = []

      for (let index = 0; index < invoice.lines.length; index++) {
        const savedLine = invoice.lines[index]
        const sourceLine = calculatedLines[index]
        let label: string
        if (sourceLine.assetType === 'TRUCK') {
          const truck = await tx.truck.findUnique({ where: { id: sourceLine.assetId }, select: { licensePlate: true, make: true, model: true } })
          label = `${truck?.licensePlate || 'Truck'} · ${truck?.make || ''} ${truck?.model || ''}`.trim()
        } else {
          const trailer = await tx.trailer.findUnique({ where: { id: sourceLine.assetId }, select: { number: true } })
          label = `Trailer ${trailer?.number || ''}`.trim()
        }
        const accountCode = `${sourceLine.assetType === 'TRUCK' ? 'TRK' : 'TRL'}-${sourceLine.assetId}`
        const account = sourceLine.assetType === 'TRUCK'
          ? await tx.fleetLedgerAccount.upsert({
              where: { truckId: sourceLine.assetId },
              create: { code: accountCode, name: `Fleet expenses · ${label}`, type: 'VEHICLE_EXPENSE', truckId: sourceLine.assetId },
              update: { name: `Fleet expenses · ${label}`, isActive: true },
            })
          : await tx.fleetLedgerAccount.upsert({
              where: { trailerId: sourceLine.assetId },
              create: { code: accountCode, name: `Fleet expenses · ${label}`, type: 'VEHICLE_EXPENSE', trailerId: sourceLine.assetId },
              update: { name: `Fleet expenses · ${label}`, isActive: true },
            })
        journalLines.push({
          account: { connect: { id: account.id } },
          invoiceLine: { connect: { id: savedLine.id } },
          category: savedLine.category,
          description: savedLine.description,
          debit: decimalFromCents(sourceLine.netCents),
          credit: decimalFromCents(0),
        })
      }

      if (vatTotalCents > 0) {
        const vatAccount = await tx.fleetLedgerAccount.upsert({
          where: { code: 'TAX-INPUT-VAT' },
          create: { code: 'TAX-INPUT-VAT', name: 'Input VAT · Tax Authority', type: 'INPUT_VAT' },
          update: { name: 'Input VAT · Tax Authority', isActive: true },
        })
        journalLines.push({
          account: { connect: { id: vatAccount.id } },
          description: `Input VAT · ${invoice.internalNumber}`,
          debit: decimalFromCents(vatTotalCents),
          credit: decimalFromCents(0),
        })
      }

      journalLines.push({
        account: { connect: { id: vendorAccount.id } },
        description: `Vendor payable · ${invoice.internalNumber}`,
        debit: decimalFromCents(0),
        credit: decimalFromCents(grandTotalCents),
      })

      await tx.purchaseJournalEntry.create({
        data: {
          invoiceId: invoice.id,
          entryDate: invoiceDate,
          description: `Purchase invoice ${invoice.internalNumber}`,
          lines: { create: journalLines },
        },
      })

      return tx.purchaseInvoice.findUniqueOrThrow({
        where: { id: invoice.id },
        include: { vendor: true, lines: { include: { truck: true, trailer: true }, orderBy: { lineNumber: 'asc' } } },
      })
    })

    await trackAPIActivity(request, 'PURCHASE_INVOICE_POST', 'PURCHASE_INVOICE', result.id, result.internalNumber, undefined, {
      vendorId: result.vendorId,
      total: Number(result.grandTotal),
      vat: Number(result.vatTotal),
      lineCount: result.lines.length,
    })
    return NextResponse.json({ success: true, invoice: serializeInvoice(result) }, { status: 201 })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token'].includes(message) ? 401
      : message === 'Insufficient permissions' ? 403
      : message.startsWith('Line ') || message.startsWith('Select ') || message.startsWith('A selected ') ? 400
      : 500
    if ((error as any)?.code === 'P2002') {
      return NextResponse.json({ error: 'That vendor invoice number is already entered for this vendor' }, { status: 409 })
    }
    console.error('Purchase invoice creation failed:', error)
    return NextResponse.json({ error: status === 401 ? 'Authentication required' : status === 403 ? 'Access denied' : status === 400 ? message : 'Failed to post purchase invoice. No partial ledger entry was saved.' }, { status })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireRolePermission(request, 'purchase-invoices', 'update')
    await ensureInventoryInvoiceColumns()
    const body = await request.json()
    if (body.action !== 'void' || typeof body.invoiceId !== 'string') {
      return NextResponse.json({ error: 'Choose a posted invoice to reverse' }, { status: 400 })
    }

    const invoiceId = body.invoiceId
    const result = await db.$transaction(async (tx) => {
      const invoice = await tx.purchaseInvoice.findUnique({ where: { id: invoiceId }, include: { lines: true } })
      if (!invoice) throw new Error('Purchase invoice not found')
      if (invoice.status !== 'POSTED') throw new Error('Only a posted invoice can be reversed')
      const original = await tx.purchaseJournalEntry.findUnique({ where: { invoiceId_isReversal: { invoiceId, isReversal: false } }, include: { lines: true } })
      if (!original || !original.lines.length) throw new Error('The invoice ledger entry is missing; it cannot be safely reversed')

      // Reverse linked stock receipts only when the stock is still available.
      for (const line of invoice.lines) {
        if (!line.inventoryItemId) continue
        const alreadyReversed = await tx.$queryRawUnsafe<any[]>(`
          SELECT "id" FROM "inventory_transactions"
          WHERE "sourceType"='PURCHASE_INVOICE' AND "sourceId"=$1 AND "type"='SUPPLIER_RETURN' LIMIT 1
        `, line.id)
        if (alreadyReversed.length) continue
        await tx.$queryRawUnsafe(`SELECT "id" FROM "inventory_items" WHERE "id"=$1 FOR UPDATE`, line.inventoryItemId)
        const balance = await tx.$queryRawUnsafe<any[]>(`
          SELECT COALESCE(SUM(CASE WHEN "type" IN ('OPENING','PURCHASE','CUSTOMER_RETURN','ADJUSTMENT_IN') THEN "quantity" WHEN "type" IN ('ISSUE','SUPPLIER_RETURN','ADJUSTMENT_OUT') THEN -"quantity" ELSE 0 END),0)::float AS qty
          FROM "inventory_transactions" WHERE "itemId"=$1
        `, line.inventoryItemId)
        const available = Number(balance[0]?.qty || 0)
        const receiptQty = Number(line.quantity)
        if (available + 0.000001 < receiptQty) {
          throw new Error(`Cannot reverse invoice: only ${available} stock units remain, but ${receiptQty} must be returned`)
        }
        await tx.$executeRawUnsafe(`
          INSERT INTO "inventory_transactions"
          ("id","itemId","type","quantity","transactionDate","reference","unitCost","notes","createdById","sourceType","sourceId")
          VALUES ($1,$2,'SUPPLIER_RETURN',$3,NOW(),$4,$5,$6,$7,'PURCHASE_INVOICE',$8)
        `,
          `itx_${randomUUID()}`, line.inventoryItemId, receiptQty, invoice.internalNumber,
          Number(line.netAmount) / receiptQty, `Stock reversed with invoice ${invoice.internalNumber}`, user.id, line.id)
      }

      await tx.purchaseJournalEntry.create({
        data: {
          invoiceId,
          entryDate: new Date(),
          description: `Reversal of ${invoice.internalNumber}`,
          isReversal: true,
          lines: {
            create: original.lines.map((line: any) => ({
              accountId: line.accountId,
              invoiceLineId: line.invoiceLineId,
              category: line.category,
              description: `Reversal · ${line.description}`,
              debit: line.credit,
              credit: line.debit,
            })),
          },
        },
      })
      return tx.purchaseInvoice.update({ where: { id: invoiceId }, data: { status: 'VOID' } })
    })

    await trackAPIActivity(request, 'PURCHASE_INVOICE_VOID', 'PURCHASE_INVOICE', result.id, result.internalNumber, { status: 'POSTED' }, { status: 'VOID', reversedById: user.id })
    return NextResponse.json({ success: true, invoiceId: result.id, status: result.status })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = ['No token provided', 'Invalid token'].includes(message) ? 401
      : message === 'Insufficient permissions' ? 403
      : message === 'Purchase invoice not found' ? 404
      : ['Only a posted invoice can be reversed', 'The invoice ledger entry is missing; it cannot be safely reversed'].includes(message) ? 409
      : 500
    console.error('Purchase invoice reversal failed:', error)
    return NextResponse.json({ error: status === 401 ? 'Authentication required' : status === 403 ? 'Access denied' : status === 404 || status === 409 ? message : 'Failed to reverse purchase invoice' }, { status })
  }
}
