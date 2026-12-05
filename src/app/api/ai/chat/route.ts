import { NextRequest, NextResponse } from 'next/server'
import { getRolePermissionManager } from '@/lib/permission-middleware'
import { db } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limiter'

export const runtime = 'nodejs'
export const maxDuration = 30

const NAVIGATION = [
  { label: 'Dashboard', href: '/' },
  { label: 'Trucks', href: '/trucks' },
  { label: 'Trailers', href: '/trailers' },
  { label: 'Tire management', href: '/tire-management' },
  { label: 'Workshop job cards', href: '/job-cards' },
  { label: 'Oil changes', href: '/oil-changes' },
  { label: 'Maintenance', href: '/maintenance' },
  { label: 'Mechanics', href: '/mechanics' },
  { label: 'Inventory', href: '/inventory' },
  { label: 'Purchase invoices', href: '/purchase-invoices' },
  { label: 'Reports', href: '/reports' },
  { label: 'Analytics', href: '/advanced-analytics' },
  { label: 'Users', href: '/users' },
  { label: 'Settings', href: '/settings' },
  { label: 'Demo', href: '/demo' },
  { label: 'Sign up', href: '/signup' },
]

const SYSTEM_PROMPT = `You are Fleet Manager Pro Copilot, the product guide for a truck and trailer fleet maintenance platform.
Help users understand features and complete workflows. Be accurate, concise, and give numbered steps.
Support English and Arabic; answer in the language used by the user.
Current date: {{currentDate}}. Current application page: {{page}}. User area: {{audience}}. Current UI language: {{language}}.
Known navigation destinations: {{navigation}}.
Explain trucks, trailers, workshop job cards, maintenance records, oil changes, tires and tire lifecycle, inventory, mechanics, purchase invoices, reports, analytics, documents, alerts, users, permissions, and settings.
A workshop job card represents a central workshop visit; related maintenance activities should be associated with the vehicle's open job card where the application supports it.
Never claim you changed data, accessed private records, or completed an operation. Do not request passwords, tokens, or sensitive credentials.
For actions that create, edit, delete, import, or otherwise change records, use an available propose_* tool only after collecting all required fields. A proposal is NOT an executed action. Never invent required values; ask the user for missing values. The user must review and explicitly confirm every proposed write in the UI. Never invent features, prices, or user-specific data.
For public visitors, explain product capabilities and guide them to demo or signup; do not disclose internal/customer data. For workshop job cards, NEVER invent or infer a service date: only propose one when the user's latest message explicitly contains an ISO date in YYYY-MM-DD format; otherwise ask the user for that date. Use only vehicle/job-card/maintenance facts included in the live context. Never claim a lookup happened if the context does not contain its result. If asked why an earlier operation failed, do not guess or blame missing fields; explain that the exact server cause is unknown unless an actual server error detail is supplied.`

export async function POST(request: NextRequest) {
  const limit = rateLimit(request, { windowMs: 60_000, maxRequests: 20 })
  if (!limit.success) return NextResponse.json({ error: 'Too many messages. Please wait a minute and try again.' }, { status: 429 })

  let audience: 'public' | 'authenticated' = 'public'
  let userContext = ''
  let canReadTrucks = false
  let canReadMaintenance = false
  let canReadReports = false
  let canCreateTruck = false
  let canCreateMaintenance = false
  let canReadTires = false
  let canCreateTireEvents = false
  try {
    const { user, permissionManager } = await getRolePermissionManager(request)
    audience = 'authenticated'
    userContext = `Authenticated role: ${user.role}. Organization scope: ${user.organizationSlug || 'assigned organization'}.`
    canReadTrucks = permissionManager.hasPermission('trucks', 'read')
    canReadMaintenance = permissionManager.hasPermission('maintenance', 'read')
    canReadReports = permissionManager.hasPermission('reports', 'read')
    canCreateTruck = permissionManager.hasPermission('trucks', 'create')
    canCreateMaintenance = permissionManager.hasPermission('maintenance', 'create')
    canReadTires = permissionManager.hasPermission('tire-management', 'read')
    canCreateTireEvents = permissionManager.hasPermission('tire-management', 'create')
    try {
      if (!canReadTrucks) throw new Error('Permission denied')
      const [truckCount, activeTruckCount, trucks] = await Promise.all([
        db.truck.count({ where: { isDeleted: false } }),
        db.truck.count({ where: { isDeleted: false, status: 'ACTIVE' } }),
        db.truck.findMany({
          where: { isDeleted: false },
          select: { licensePlate: true, make: true, model: true, year: true, status: true, currentMileage: true },
          orderBy: { createdAt: 'desc' },
          take: 8
        })
      ])
      userContext += `\nLive fleet snapshot (permission checked; organization-scoped): ${truckCount} trucks total, ${activeTruckCount} active. Recent trucks: ${JSON.stringify(trucks)}.`
    } catch {
      userContext += '\nTruck records were not loaded because the user lacks truck-read permission or the fleet data is temporarily unavailable.'
    }
    try {
      if (canReadTires) {
        const [totalTires, stockTires, installedTires, damagedTires] = await Promise.all([
          db.tire.count({ where: { deletedAt: null } }),
          db.tire.count({ where: { deletedAt: null, lifecycleStatus: 'STOCK' } }),
          db.tire.count({ where: { deletedAt: null, lifecycleStatus: 'INSTALLED' } }),
          db.tire.count({ where: { deletedAt: null, lifecycleStatus: 'DAMAGED' } })
        ])
        userContext += `\nLive tire snapshot (permission checked; organization-scoped): ${totalTires} tires total, ${stockTires} in stock, ${installedTires} installed, ${damagedTires} damaged.`
      }
    } catch {
      userContext += '\nTire totals are temporarily unavailable.'
    }
    try {
      if (!canReadMaintenance) throw new Error('Permission denied')
      const [jobCardsOpen, oilChangeCount, maintenanceCount] = await Promise.all([
        db.workshopJobCard.count({ where: { status: { in: ['OPEN', 'IN_PROGRESS'] } } }),
        db.maintenanceRecord.count({ where: { isDeleted: false, isOilChange: true } }),
        db.maintenanceRecord.count({ where: { isDeleted: false } })
      ])
      userContext += `\nLive maintenance snapshot (permission checked; organization-scoped): ${maintenanceCount} truck maintenance records, ${oilChangeCount} oil-change records, ${jobCardsOpen} open/in-progress workshop job cards.`
    } catch {
      userContext += '\nMaintenance records were not loaded because the user lacks maintenance-read permission or the data is temporarily unavailable.'
    }
    try {
      if (!canReadReports) throw new Error('Permission denied')
      const reportStart = new Date()
      reportStart.setMonth(reportStart.getMonth() - 6)
      const [truckCosts, trailerCosts] = await Promise.all([
        db.maintenanceRecord.aggregate({
          where: { isDeleted: false, datePerformed: { gte: reportStart } },
          _count: { _all: true },
          _sum: { partsCost: true, laborCost: true, totalCost: true }
        }),
        db.trailerMaintenanceRecord.aggregate({
          where: { isDeleted: false, datePerformed: { gte: reportStart } },
          _count: { _all: true },
          _sum: { partsCost: true, laborCost: true, totalCost: true }
        })
      ])
      userContext += `\nSix-month maintenance cost snapshot (reports permission checked; truck and trailer maintenance records are separate from job-card totals): trucks: ${truckCosts._count._all} records, parts ${truckCosts._sum.partsCost ?? 0}, labor ${truckCosts._sum.laborCost ?? 0}, total ${truckCosts._sum.totalCost ?? 0}; trailers: ${trailerCosts._count._all} records, parts ${trailerCosts._sum.partsCost ?? 0}, labor ${trailerCosts._sum.laborCost ?? 0}, total ${trailerCosts._sum.totalCost ?? 0}.`
    } catch {
      userContext += '\nCost summaries were not loaded because the user lacks report-read permission or report data is temporarily unavailable.'
    }
  } catch {
    // Public product guidance is intentionally available without an account.
  }

  try {
    const body = await request.json()
    const messages = Array.isArray(body.messages) ? body.messages.slice(-12) : []
    const page = typeof body.page === 'string' ? body.page.slice(0, 160) : '/'
    const language = body.language === 'ar' ? 'Arabic' : 'English'
    if (!messages.length || messages.some((m: any) => !['user', 'assistant'].includes(m?.role) || typeof m?.content !== 'string' || m.content.length > 4000)) {
      return NextResponse.json({ error: 'Please send a valid chat message.' }, { status: 400 })
    }

    const latestUserMessage = [...messages].reverse().find((item: any) => item.role === 'user')?.content || ''
    const currentDate = new Date().toISOString().slice(0, 10)
    let vehicleLookup: { truckId: string; licensePlate: string; make: string; model: string; year: number; currentMileage: number; status: string; openJobCard: { jobNumber: string; status: string; serviceDate: string; serviceType: string } | null; latestMaintenance: { datePerformed: string; serviceType: string; currentMileage: number | null; isOilChange: boolean; description: string | null } | null } | null = null

    // Resolve the most recently mentioned Saudi-style plate from the recent conversation. This
    // preserves the preflight when the user supplies a missing field (such as the date) in a follow-up.
    const plateMention = [...messages].reverse()
      .filter((item: any) => item.role === 'user')
      .map((item: any) => item.content.match(/\b\d{4}\s*[A-Z]{3}\b/i))
      .find(Boolean)
    if (audience === 'authenticated' && canReadTrucks && canReadMaintenance && plateMention) {
      try {
        const normalizedPlate = plateMention[0].replace(/[^a-z0-9]/gi, '').toUpperCase()
        const candidates = await db.truck.findMany({
          where: { isDeleted: false, licensePlate: { contains: plateMention[0].trim().slice(0, 4), mode: 'insensitive' } },
          select: { id: true, licensePlate: true, make: true, model: true, year: true, currentMileage: true, status: true },
          take: 20
        })
        const matches = candidates.filter((truck: any) => String(truck.licensePlate || '').replace(/[^a-z0-9]/gi, '').toUpperCase() === normalizedPlate)
        if (matches.length === 1) {
          const truck = matches[0]
          const [openCards, latestRecords] = await Promise.all([
            db.workshopJobCard.findMany({
              where: { truckId: truck.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
              select: { jobNumber: true, status: true, serviceDate: true, serviceType: true },
              orderBy: [{ serviceDate: 'desc' }, { createdAt: 'desc' }],
              take: 5
            }),
            db.maintenanceRecord.findMany({
              where: { truckId: truck.id, isDeleted: false },
              select: { datePerformed: true, serviceType: true, currentMileage: true, isOilChange: true, description: true },
              orderBy: [{ datePerformed: 'desc' }, { createdAt: 'desc' }],
              take: 5
            })
          ])
          vehicleLookup = {
            truckId: truck.id,
            licensePlate: truck.licensePlate,
            make: truck.make,
            model: truck.model,
            year: truck.year,
            currentMileage: truck.currentMileage,
            status: truck.status,
            openJobCard: openCards[0] ? {
              jobNumber: openCards[0].jobNumber,
              status: openCards[0].status,
              serviceDate: openCards[0].serviceDate.toISOString(),
              serviceType: openCards[0].serviceType
            } : null,
            latestMaintenance: latestRecords[0] ? {
              datePerformed: latestRecords[0].datePerformed.toISOString(),
              serviceType: latestRecords[0].serviceType,
              currentMileage: latestRecords[0].currentMileage,
              isOilChange: latestRecords[0].isOilChange,
              description: latestRecords[0].description
            } : null
          }
          userContext += `\nExact vehicle lookup for ${truck.licensePlate}: ${JSON.stringify(vehicleLookup)}. This lookup is based on the exact normalized license plate and tenant database.`
        } else {
          userContext += `\nExact vehicle lookup for plate ${plateMention[0]}: ${matches.length ? 'multiple matching trucks; do not choose one' : 'no exact truck match'}. Ask the user to resolve the plate; do not invent vehicle details.`
        }
      } catch (lookupError) {
        console.error('Fleet AI vehicle preflight lookup failed:', lookupError)
        userContext += `\nExact vehicle/job-card lookup for ${plateMention[0]} failed. Do not claim that open job-card or maintenance history was checked; ask the user to retry or open the Workshop Job Cards page.`
      }
    }

    // Prefer the user's direct Gemini key; this bypasses Vercel AI Gateway billing.
    const geminiApiKey = process.env.GeminiAPIKey || process.env.GEMINI_API_KEY
    const deepseekApiKey = process.env.DEEPSEEK_API_KEY
    const gatewayToken = process.env.AI_GATEWAY_API_KEY || request.headers.get('x-vercel-oidc-token') || process.env.VERCEL_OIDC_TOKEN
    if (!geminiApiKey && !deepseekApiKey && !gatewayToken) {
      return NextResponse.json({ error: 'AI assistant is not configured. Set GeminiAPIKey in the server environment.' }, { status: 503 })
    }
    const useDirectGemini = Boolean(geminiApiKey)
    const useDirectDeepSeek = !useDirectGemini && Boolean(deepseekApiKey)
    const providerUrl = useDirectGemini
      ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
      : useDirectDeepSeek
        ? 'https://api.deepseek.com/chat/completions'
        : (process.env.AI_GATEWAY_URL || 'https://ai-gateway.vercel.sh/v1/chat/completions')
    const providerToken = useDirectGemini ? geminiApiKey : useDirectDeepSeek ? deepseekApiKey : gatewayToken
    const model = useDirectGemini
      ? (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite')
      : useDirectDeepSeek
        ? (process.env.DEEPSEEK_MODEL || 'deepseek-flash')
        : (process.env.FLEET_AI_MODEL || 'deepseek/deepseek-v4-flash')

    const system = SYSTEM_PROMPT
      .replace('{{page}}', page)
      .replace('{{audience}}', audience)
      .replace('{{language}}', language)
      .replace('{{currentDate}}', currentDate)
      .replace('{{navigation}}', NAVIGATION.map(item => `${item.label}: ${item.href}`).join('\n'))
      + '\n' + userContext

    const response = await fetch(providerUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${providerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: 900,
        messages: [{ role: 'system', content: system }, ...messages.map((m: any) => ({ role: m.role, content: m.content }))],
        tools: [
        ...(canCreateTruck ? [{
          type: 'function' as const,
          function: {
            name: 'propose_create_truck',
            description: 'Prepare a truck registration for the user to review and explicitly confirm. Never call unless all required fields were supplied by the user.',
            parameters: {
              type: 'object',
              properties: {
                vin: { type: 'string', minLength: 1, maxLength: 100 },
                make: { type: 'string', minLength: 1, maxLength: 100 },
                model: { type: 'string', minLength: 1, maxLength: 100 },
                year: { type: 'integer', minimum: 1900, maximum: 2100 },
                licensePlate: { type: 'string', minLength: 1, maxLength: 50 },
                currentMileage: { type: 'integer', minimum: 0 },
                driverName: { type: 'string', maxLength: 120 },
                status: { type: 'string', enum: ['ACTIVE', 'INACTIVE', 'MAINTENANCE'] }
              },
              required: ['vin', 'make', 'model', 'year', 'licensePlate', 'currentMileage'],
              additionalProperties: false
            }
          }
        }] : []),
        ...(canCreateMaintenance && canReadTrucks ? [{
          type: 'function' as const,
          function: {
            name: 'propose_issue_spare_part',
            description: 'Prepare a spare-parts issue from inventory to a truck. Identify inventory item by exact part number or exact name, truck by exact license plate, and provide a positive quantity. The user must confirm. This creates or reuses the truck open workshop job card.',
            parameters: {
              type: 'object',
              properties: {
                itemIdentifier: { type: 'string', minLength: 1, maxLength: 120 },
                licensePlate: { type: 'string', minLength: 1, maxLength: 50 },
                quantity: { type: 'number', exclusiveMinimum: 0, maximum: 100000 },
                driverName: { type: 'string', maxLength: 160 },
                notes: { type: 'string', maxLength: 2000 }
              },
              required: ['itemIdentifier', 'licensePlate', 'quantity'],
              additionalProperties: false
            }
          }
        }] : []),
        ...(canCreateMaintenance && canReadTrucks ? [{
          type: 'function' as const,
          function: {
            name: 'propose_create_oil_change',
            description: 'Prepare an oil-change maintenance record for explicit confirmation. Use the exact truck license plate supplied by the user. Require service date; do not invent mileage or oil quantity.',
            parameters: {
              type: 'object',
              properties: {
                licensePlate: { type: 'string', minLength: 1, maxLength: 50 },
                datePerformed: { type: 'string', minLength: 10, maxLength: 40 },
                currentMileage: { type: 'integer', minimum: 0 },
                oilQuantityLiters: { type: 'number', exclusiveMinimum: 0, maximum: 500 },
                oilChangeInterval: { type: 'integer', minimum: 1, maximum: 100000 },
                partsCost: { type: 'number', minimum: 0, maximum: 10000000 },
                laborCost: { type: 'number', minimum: 0, maximum: 10000000 },
                description: { type: 'string', maxLength: 2000 },
                driverName: { type: 'string', maxLength: 120 },
                mechanicName: { type: 'string', maxLength: 120 }
              },
              required: ['licensePlate', 'datePerformed'],
              additionalProperties: false
            }
          }
        }] : []),
        ...(canCreateMaintenance && canReadTrucks ? [{
          type: 'function' as const,
          function: {
            name: 'propose_create_job_card',
            description: 'Prepare a workshop job card for explicit user confirmation. Use the truck license plate, never guess a database ID. Call only when plate, service date, and service type are known.',
            parameters: {
              type: 'object',
              properties: {
                licensePlate: { type: 'string', minLength: 1, maxLength: 50 },
                serviceDate: { type: 'string', minLength: 10, maxLength: 40 },
                serviceType: { type: 'string', minLength: 1, maxLength: 120 },
                reportedIssue: { type: 'string', maxLength: 2000 },
                driverName: { type: 'string', maxLength: 120 },
                technicianName: { type: 'string', maxLength: 120 },
                odometerKm: { type: 'integer', minimum: 0 },
                priority: { type: 'string', enum: ['LOW', 'NORMAL', 'HIGH', 'URGENT'] }
              },
              required: ['licensePlate', 'serviceDate', 'serviceType'],
              additionalProperties: false
            }
          }
        }] : []),
        ...(canReadTires && canCreateTireEvents ? [{
          type: 'function' as const,
          function: {
            name: 'propose_tire_lifecycle_event',
            description: 'Prepare a tire lifecycle event for explicit confirmation. Supported event types are DAMAGE, REMOVE, REPAIR, INSPECT, and DISPOSE. Identify the tire by its exact serial number or internal TY code. For INSTALL, TRANSFER, POSITION_CHANGE, or ISSUE, guide the user to the Tire Management page instead.',
            parameters: {
              type: 'object',
              properties: {
                identifier: { type: 'string', minLength: 1, maxLength: 80 },
                eventType: { type: 'string', enum: ['DAMAGE', 'REMOVE', 'REPAIR', 'INSPECT', 'DISPOSE'] },
                reason: { type: 'string', minLength: 1, maxLength: 2000 },
                damageType: { type: 'string', maxLength: 160 },
                repairable: { type: 'boolean' },
                driverName: { type: 'string', maxLength: 160 },
                odometerKm: { type: 'integer', minimum: 0 },
                cost: { type: 'number', minimum: 0, maximum: 10000000 },
                treadDepthMm: { type: 'number', minimum: 0, maximum: 100 },
                pressurePsi: { type: 'number', minimum: 0, maximum: 300 },
                condition: { type: 'string', enum: ['NEW', 'GOOD', 'FAIR', 'POOR', 'UNSERVICEABLE'] },
                notes: { type: 'string', maxLength: 4000 }
              },
              required: ['identifier', 'eventType', 'reason'],
              additionalProperties: false
            }
          }
        }] : []),
        ...(canReadTires && canCreateTireEvents ? [{
          type: 'function' as const,
          function: {
            name: 'propose_tire_vehicle_event',
            description: 'Prepare a tire installation, transfer, wheel-position change, or issue-to-vehicle operation for confirmation. Identify the tire by exact serial/TY code and destination by exact truck plate or trailer label. INSTALL, TRANSFER, and POSITION_CHANGE require wheel position.',
            parameters: {
              type: 'object',
              properties: {
                identifier: { type: 'string', minLength: 1, maxLength: 80 },
                eventType: { type: 'string', enum: ['INSTALL', 'TRANSFER', 'POSITION_CHANGE', 'ISSUE'] },
                vehicleType: { type: 'string', enum: ['truck', 'trailer'] },
                vehicleLabel: { type: 'string', minLength: 1, maxLength: 80 },
                position: { type: 'string', maxLength: 80 },
                reason: { type: 'string', maxLength: 2000 },
                driverName: { type: 'string', maxLength: 160 },
                odometerKm: { type: 'integer', minimum: 0 },
                cost: { type: 'number', minimum: 0, maximum: 10000000 }
              },
              required: ['identifier', 'eventType', 'vehicleType', 'vehicleLabel'],
              additionalProperties: false
            }
          }
        }] : []),
        {
          type: 'function',
          function: {
            name: 'navigate_to_page',
            description: 'Offer to navigate the user to a known Fleet Manager page when it directly helps answer their question.',
            parameters: {
              type: 'object',
              properties: {
                destination: { type: 'string', enum: NAVIGATION.map(item => item.href) },
                reason: { type: 'string' }
              },
              required: ['destination', 'reason'],
              additionalProperties: false
            }
          }
        }],
        tool_choice: 'auto'
      }),
      signal: AbortSignal.timeout(25_000)
    })

    if (!response.ok) {
      console.error('Fleet AI provider error:', response.status, (await response.text()).slice(0, 500))
      return NextResponse.json({ error: 'The assistant is temporarily unavailable. Please try again.' }, { status: 502 })
    }

    const result = await response.json()
    const message = result.choices?.[0]?.message
    const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
    let navigation = null
    let action = null
    let actionValidationMessage: string | null = null
    for (const call of toolCalls) {
      try {
        const args = JSON.parse(call.function?.arguments || '{}')
        if (call.function?.name === 'navigate_to_page') {
          const destination = NAVIGATION.find(item => item.href === args.destination)
          if (destination) navigation = { ...destination, reason: String(args.reason || '').slice(0, 240) }
        }
        if (canCreateTruck && call.function?.name === 'propose_create_truck') {
          const valid = typeof args.vin === 'string' && args.vin.trim().length > 0 && args.vin.trim().length <= 100 && typeof args.make === 'string' && args.make.trim().length > 0 && args.make.trim().length <= 100 && typeof args.model === 'string' && args.model.trim().length > 0 && args.model.trim().length <= 100 && Number.isInteger(args.year) && args.year >= 1900 && args.year <= new Date().getFullYear() + 1 && typeof args.licensePlate === 'string' && args.licensePlate.trim().length > 0 && args.licensePlate.trim().length <= 50 && Number.isInteger(args.currentMileage) && args.currentMileage >= 0 && args.currentMileage <= 1000000000
          if (valid) action = { type: 'create_truck', payload: { vin: args.vin.trim(), make: args.make.trim(), model: args.model.trim(), year: args.year, licensePlate: args.licensePlate.trim(), currentMileage: args.currentMileage, ...(typeof args.driverName === 'string' && args.driverName.trim() ? { driverName: args.driverName.trim() } : {}), status: ['ACTIVE', 'INACTIVE', 'MAINTENANCE'].includes(args.status) ? args.status : 'ACTIVE' } }
        }
        if (canCreateMaintenance && canReadTrucks && call.function?.name === 'propose_issue_spare_part') {
          const valid = typeof args.itemIdentifier === 'string' && args.itemIdentifier.trim().length > 0 && args.itemIdentifier.trim().length <= 120 && typeof args.licensePlate === 'string' && args.licensePlate.trim().length > 0 && args.licensePlate.trim().length <= 50 && typeof args.quantity === 'number' && Number.isFinite(args.quantity) && args.quantity > 0 && args.quantity <= 100000
          if (valid) action = { type: 'issue_spare_part', payload: { itemIdentifier: args.itemIdentifier.trim(), licensePlate: args.licensePlate.trim(), quantity: args.quantity, ...(typeof args.driverName === 'string' && args.driverName.trim().length <= 160 ? { driverName: args.driverName.trim() } : {}), ...(typeof args.notes === 'string' && args.notes.trim().length <= 2000 ? { notes: args.notes.trim() } : {}) } }
        }
        if (canCreateMaintenance && canReadTrucks && call.function?.name === 'propose_create_job_card') {
          const parsedDate = typeof args.serviceDate === 'string' ? new Date(args.serviceDate) : null
          const explicitDate = latestUserMessage.match(/\b20\d{2}-\d{2}-\d{2}\b/)?.[0]
          const dateIsExplicit = Boolean(explicitDate && parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === explicitDate)
          const valid = typeof args.licensePlate === 'string' && args.licensePlate.trim().length > 0 && args.licensePlate.trim().length <= 50 && parsedDate && !Number.isNaN(parsedDate.getTime()) && typeof args.serviceType === 'string' && args.serviceType.trim().length > 0 && args.serviceType.trim().length <= 120
          const actionPlate = typeof args.licensePlate === 'string' ? args.licensePlate.replace(/[^a-z0-9]/gi, '').toUpperCase() : ''
          const verifiedPlate = vehicleLookup?.licensePlate.replace(/[^a-z0-9]/gi, '').toUpperCase()
          if (!vehicleLookup) {
            actionValidationMessage = 'I could not verify this exact truck and its open job-card status. Please check the license plate and try again; nothing has been saved.'
          } else if (!actionPlate || actionPlate !== verifiedPlate) {
            actionValidationMessage = `The proposed plate does not match the verified truck ${vehicleLookup.licensePlate}. Please use the exact verified plate; nothing has been saved.`
          } else if (!dateIsExplicit) {
            actionValidationMessage = 'Please provide the workshop service date in YYYY-MM-DD format. I will not assume or invent a date.'
          } else if (valid) {
            action = {
              type: 'create_job_card',
              payload: {
                licensePlate: args.licensePlate.trim(),
                serviceDate: parsedDate!.toISOString(),
                serviceType: args.serviceType.trim(),
                ...(typeof args.reportedIssue === 'string' && args.reportedIssue.trim() ? { reportedIssue: args.reportedIssue.trim().slice(0, 2000) } : {}),
                ...(typeof args.driverName === 'string' && args.driverName.trim() ? { driverName: args.driverName.trim() } : {}),
                ...(typeof args.technicianName === 'string' && args.technicianName.trim() ? { technicianName: args.technicianName.trim() } : {}),
                ...(Number.isInteger(args.odometerKm) && args.odometerKm >= 0 ? { odometerKm: args.odometerKm } : {}),
                priority: ['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(args.priority) ? args.priority : 'NORMAL'
              },
              existingOpenJobCard: vehicleLookup?.openJobCard || null
            }
          }
        }
        if (canReadTires && canCreateTireEvents && call.function?.name === 'propose_tire_vehicle_event') {
          const allowedEvents = ['INSTALL', 'TRANSFER', 'POSITION_CHANGE', 'ISSUE']
          const needsPosition = ['INSTALL', 'TRANSFER', 'POSITION_CHANGE'].includes(args.eventType)
          const valid = typeof args.identifier === 'string' && args.identifier.trim().length > 0 && args.identifier.trim().length <= 80 && allowedEvents.includes(args.eventType) && ['truck', 'trailer'].includes(args.vehicleType) && typeof args.vehicleLabel === 'string' && args.vehicleLabel.trim().length > 0 && args.vehicleLabel.trim().length <= 80 && (!needsPosition || (typeof args.position === 'string' && args.position.trim().length > 0 && args.position.trim().length <= 80))
          if (valid) action = { type: 'create_tire_vehicle_event', payload: { identifier: args.identifier.trim(), eventType: args.eventType, vehicleType: args.vehicleType, vehicleLabel: args.vehicleLabel.trim(), ...(typeof args.position === 'string' && args.position.trim().length <= 80 ? { position: args.position.trim() } : {}), ...(typeof args.reason === 'string' && args.reason.trim().length <= 2000 ? { reason: args.reason.trim() } : {}), ...(typeof args.driverName === 'string' && args.driverName.trim().length <= 160 ? { driverName: args.driverName.trim() } : {}), ...(Number.isInteger(args.odometerKm) && args.odometerKm >= 0 && args.odometerKm <= 1000000000 ? { odometerKm: args.odometerKm } : {}), ...(typeof args.cost === 'number' && args.cost >= 0 && args.cost <= 10000000 ? { cost: args.cost } : {}) } }
        }
        if (canReadTires && canCreateTireEvents && call.function?.name === 'propose_tire_lifecycle_event') {
          const allowedEvents = ['DAMAGE', 'REMOVE', 'REPAIR', 'INSPECT', 'DISPOSE']
          const valid = typeof args.identifier === 'string' && args.identifier.trim().length > 0 && args.identifier.trim().length <= 80 && allowedEvents.includes(args.eventType) && typeof args.reason === 'string' && args.reason.trim().length > 0 && args.reason.trim().length <= 2000
          if (valid) action = { type: 'create_tire_event', payload: { identifier: args.identifier.trim(), eventType: args.eventType, reason: args.reason.trim(), ...(typeof args.damageType === 'string' && args.damageType.trim().length <= 160 ? { damageType: args.damageType.trim() } : {}), ...(typeof args.repairable === 'boolean' ? { repairable: args.repairable } : {}), ...(typeof args.driverName === 'string' && args.driverName.trim().length <= 160 ? { driverName: args.driverName.trim() } : {}), ...(Number.isInteger(args.odometerKm) && args.odometerKm >= 0 && args.odometerKm <= 1000000000 ? { odometerKm: args.odometerKm } : {}), ...(typeof args.cost === 'number' && args.cost >= 0 && args.cost <= 10000000 ? { cost: args.cost } : {}), ...(typeof args.treadDepthMm === 'number' && args.treadDepthMm >= 0 && args.treadDepthMm <= 100 ? { treadDepthMm: args.treadDepthMm } : {}), ...(typeof args.pressurePsi === 'number' && args.pressurePsi >= 0 && args.pressurePsi <= 300 ? { pressurePsi: args.pressurePsi } : {}), ...(typeof args.condition === 'string' && ['NEW', 'GOOD', 'FAIR', 'POOR', 'UNSERVICEABLE'].includes(args.condition) ? { condition: args.condition } : {}), ...(typeof args.notes === 'string' && args.notes.length <= 4000 ? { notes: args.notes } : {}) } }
        }
        if (canCreateMaintenance && canReadTrucks && call.function?.name === 'propose_create_oil_change') {
          const parsedDate = typeof args.datePerformed === 'string' ? new Date(args.datePerformed) : null
          const valid = typeof args.licensePlate === 'string' && args.licensePlate.trim().length > 0 && args.licensePlate.trim().length <= 50 && parsedDate && !Number.isNaN(parsedDate.getTime())
          if (valid) action = { type: 'create_oil_change', payload: { licensePlate: args.licensePlate.trim(), datePerformed: parsedDate.toISOString(), ...(Number.isInteger(args.currentMileage) && args.currentMileage >= 0 ? { currentMileage: args.currentMileage } : {}), ...(typeof args.oilQuantityLiters === 'number' && args.oilQuantityLiters > 0 && args.oilQuantityLiters <= 500 ? { oilQuantityLiters: args.oilQuantityLiters } : {}), ...(Number.isInteger(args.oilChangeInterval) && args.oilChangeInterval > 0 ? { oilChangeInterval: args.oilChangeInterval } : {}), partsCost: typeof args.partsCost === 'number' && args.partsCost >= 0 && args.partsCost <= 10000000 ? args.partsCost : 0, laborCost: typeof args.laborCost === 'number' && args.laborCost >= 0 && args.laborCost <= 10000000 ? args.laborCost : 0, serviceType: 'OIL CHANGE', isOilChange: true, status: 'COMPLETED', ...(typeof args.description === 'string' && args.description.trim() ? { description: args.description.trim().slice(0, 2000) } : {}), ...(typeof args.driverName === 'string' && args.driverName.trim() ? { driverName: args.driverName.trim() } : {}), ...(typeof args.mechanicName === 'string' && args.mechanicName.trim() ? { mechanicName: args.mechanicName.trim() } : {}) } }
        }
      } catch { /* Ignore malformed model tool arguments. */ }
    }
    return NextResponse.json({
      message: action ? 'Please review the proposed operation below. Nothing has been saved yet.' : actionValidationMessage || (typeof message?.content === 'string' && message.content.trim() ? message.content : 'I can help you find the right page. What are you trying to do.'),
      navigation,
      action
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('Fleet AI request failed:', error)
    return NextResponse.json({ error: 'Unable to process your message right now.' }, { status: 500 })
  }
}
