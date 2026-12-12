import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { db, findOrganizationById } from '@/lib/db'
import { requireRolePermission } from '@/lib/permission-middleware'
import { ensureShipmentSchema } from '@/lib/shipment-tracking'

const statuses = ['ASSIGNED', 'AWAITING_PICKUP', 'PICKED_UP', 'IN_TRANSIT', 'AT_CHECKPOINT', 'DELAYED', 'DELIVERED', 'FAILED_DELIVERY', 'CANCELLED']
const transitions: Record<string, string[]> = { ASSIGNED: ['AWAITING_PICKUP', 'PICKED_UP', 'CANCELLED'], AWAITING_PICKUP: ['PICKED_UP', 'DELAYED', 'CANCELLED'], PICKED_UP: ['IN_TRANSIT', 'DELAYED', 'FAILED_DELIVERY'], IN_TRANSIT: ['AT_CHECKPOINT', 'DELAYED', 'DELIVERED', 'FAILED_DELIVERY'], AT_CHECKPOINT: ['IN_TRANSIT', 'DELAYED', 'DELIVERED', 'FAILED_DELIVERY'], DELAYED: ['IN_TRANSIT', 'AT_CHECKPOINT', 'DELIVERED', 'FAILED_DELIVERY'], FAILED_DELIVERY: ['IN_TRANSIT', 'DELIVERED', 'CANCELLED'] }
const clean = (value: unknown, max = 180) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
function errorResponse(error: unknown) { const message = error instanceof Error ? error.message : ''; const status = ['No token provided', 'Invalid token'].includes(message) ? 401 : message === 'Insufficient permissions' ? 403 : message === 'Shipment not found' || message === 'This shipment is closed.' || message.startsWith('Invalid status transition') ? 409 : 500; return NextResponse.json({ error: status === 401 ? 'Authentication required' : status === 403 ? 'Access denied' : status === 409 ? message : 'Shipment operation failed' }, { status }) }

export async function GET(request: NextRequest) {
  try {
    await requireRolePermission(request, 'trucks', 'read')
    await ensureShipmentSchema()
    const params = new URL(request.url).searchParams
    const rows = await db.$queryRawUnsafe<any[]>("SELECT s.\"id\",s.\"shipmentNumber\",s.\"customerName\",s.\"origin\",s.\"destination\",s.\"truckId\",s.\"trailerId\",s.\"driverName\",s.\"expectedDeliveryAt\",s.\"currentLocation\",s.\"status\",s.\"notes\",s.\"createdById\",s.\"createdAt\",s.\"updatedAt\",s.\"shareEnabled\",t.\"licensePlate\" AS \"truckPlate\",tr.\"number\" AS \"trailerNumber\" FROM \"shipments\" s LEFT JOIN \"trucks\" t ON t.\"id\"=s.\"truckId\" LEFT JOIN \"trailers\" tr ON tr.\"id\"=s.\"trailerId\" WHERE ($1='' OR s.\"status\"=$1) AND ($2='' OR s.\"shipmentNumber\" ILIKE '%' || $2 || '%' OR s.\"customerName\" ILIKE '%' || $2 || '%' OR s.\"origin\" ILIKE '%' || $2 || '%' OR s.\"destination\" ILIKE '%' || $2 || '%') ORDER BY s.\"updatedAt\" DESC LIMIT 300", params.get('status') || '', params.get('search') || '')
    const history = rows.length ? await db.$queryRawUnsafe<any[]>("SELECT * FROM \"shipment_status_history\" WHERE \"shipmentId\" = ANY($1::text[]) ORDER BY \"createdAt\" DESC", rows.map(row => row.id)) : []
    return NextResponse.json({ shipments: rows, history })
  } catch (error) { return errorResponse(error) }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireRolePermission(request, 'trucks', 'create')
    await ensureShipmentSchema()
    const body = await request.json()
    if (body.action === 'updateStatus') {
      const id = clean(body.id, 80), status = clean(body.status, 40), location = clean(body.location, 180), note = clean(body.note, 1000)
      if (!id || !statuses.includes(status)) return NextResponse.json({ error: 'Choose a valid shipment status.' }, { status: 400 })
      await db.$transaction(async tx => {
        const existing = await tx.$queryRawUnsafe<any[]>("SELECT \"status\" FROM \"shipments\" WHERE \"id\"=$1 FOR UPDATE", id)
        if (!existing.length) throw new Error('Shipment not found')
        const previous = existing[0].status
        if (['DELIVERED', 'CANCELLED'].includes(previous)) throw new Error('This shipment is closed.')
        if (status !== previous && !(transitions[previous] || []).includes(status)) throw new Error('Invalid status transition. Update the shipment in its proper sequence.')
        await tx.$executeRawUnsafe("UPDATE \"shipments\" SET \"status\"=$2, \"currentLocation\"=COALESCE(NULLIF($3, ''), \"currentLocation\"), \"updatedAt\"=NOW() WHERE \"id\"=$1", id, status, location)
        await tx.$executeRawUnsafe("INSERT INTO \"shipment_status_history\" (\"id\",\"shipmentId\",\"fromStatus\",\"toStatus\",\"location\",\"note\",\"createdById\") VALUES ($1,$2,$3,$4,$5,$6,$7)", 'shh_' + randomUUID(), id, previous, status, location || null, note || null, user.id)
      })
      return NextResponse.json({ success: true })
    }
    if (body.action === 'revokeShare') {
      const rows = await db.$queryRawUnsafe<any[]>("UPDATE \"shipments\" SET \"shareTokenHash\"=NULL, \"shareEnabled\"=FALSE, \"updatedAt\"=NOW() WHERE \"id\"=$1 RETURNING \"id\"", clean(body.id, 80))
      if (!rows.length) return NextResponse.json({ error: 'Shipment not found.' }, { status: 404 })
      return NextResponse.json({ success: true })
    }
    if (body.action === 'createShare') {
      if (!user.organizationId) return NextResponse.json({ error: 'Organization context unavailable.' }, { status: 400 })
      const token = randomBytes(32).toString('base64url')
      const rows = await db.$queryRawUnsafe<any[]>("UPDATE \"shipments\" SET \"shareTokenHash\"=$2, \"shareEnabled\"=TRUE, \"updatedAt\"=NOW() WHERE \"id\"=$1 RETURNING \"id\"", clean(body.id, 80), digest(token))
      if (!rows.length) return NextResponse.json({ error: 'Shipment not found.' }, { status: 404 })
      const organization = await findOrganizationById(user.organizationId)
      const base = (process.env.NEXT_PUBLIC_APP_URL || 'https://fleetinspections.tech').replace(/\/$/, '')
      return NextResponse.json({ url: base + '/track/' + encodeURIComponent(organization.slug) + '/' + token })
    }
    const number = clean(body.shipmentNumber, 60) || 'SHP-' + Date.now().toString(36).toUpperCase()
    const customer = clean(body.customerName), origin = clean(body.origin), destination = clean(body.destination)
    if (!customer || !origin || !destination) return NextResponse.json({ error: 'Customer, origin and destination are required.' }, { status: 400 })
    const truckId = clean(body.truckId, 80) || null, trailerId = clean(body.trailerId, 80) || null
    if (truckId && !await db.truck.findFirst({ where: { id: truckId, isDeleted: false }, select: { id: true } })) return NextResponse.json({ error: 'Truck not found.' }, { status: 400 })
    if (trailerId && !await db.trailer.findFirst({ where: { id: trailerId, isDeleted: false }, select: { id: true } })) return NextResponse.json({ error: 'Trailer not found.' }, { status: 400 })
    let expected: string | null = null
    if (body.expectedDeliveryAt) { const parsed = new Date(body.expectedDeliveryAt); if (!Number.isFinite(parsed.getTime())) return NextResponse.json({ error: 'Expected delivery date is invalid.' }, { status: 400 }); expected = parsed.toISOString() }
    const id = 'shp_' + randomUUID()
    const rows = await db.$queryRawUnsafe<any[]>("INSERT INTO \"shipments\" (\"id\",\"shipmentNumber\",\"customerName\",\"origin\",\"destination\",\"truckId\",\"trailerId\",\"driverName\",\"expectedDeliveryAt\",\"status\",\"notes\",\"createdById\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamp(3),'ASSIGNED',$10,$11) RETURNING \"id\",\"shipmentNumber\",\"customerName\",\"origin\",\"destination\",\"truckId\",\"trailerId\",\"driverName\",\"expectedDeliveryAt\",\"status\",\"notes\",\"createdAt\",\"updatedAt\"", id, number, customer, origin, destination, truckId, trailerId, clean(body.driverName, 140) || null, expected, clean(body.notes, 1000) || null, user.id)
    await db.$executeRawUnsafe("INSERT INTO \"shipment_status_history\" (\"id\",\"shipmentId\",\"toStatus\",\"note\",\"createdById\") VALUES ($1,$2,'ASSIGNED','Shipment created',$3)", 'shh_' + randomUUID(), id, user.id)
    return NextResponse.json({ shipment: rows[0] }, { status: 201 })
  } catch (error) { return errorResponse(error) }
}