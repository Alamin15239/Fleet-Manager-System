import { NextRequest, NextResponse } from 'next/server'
import { Resend } from 'resend'
import { randomBytes } from 'crypto'
import { NotificationService } from '@/lib/notification-service'
import { controlDb, getPrimaryOrganization, withOrganization } from '@/lib/db'

export const runtime = 'nodejs'

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] || character)
}

async function documentShareUrl(db: any, organizationSlug: string, document: { id: string; fileName?: string | null; shareToken?: string | null; shareExpiresAt?: Date | null }) {
  if (!document.fileName) return null
  let token = document.shareToken
  let expiresAt = document.shareExpiresAt
  if (!token || !expiresAt || expiresAt <= new Date()) {
    token = randomBytes(32).toString('hex')
    expiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
    await db.vehicleDocument.update({ where: { id: document.id }, data: { shareToken: token, shareExpiresAt: expiresAt } })
  }
  // Public document links in notification emails must always use the canonical .tech domain,
  // regardless of NEXT_PUBLIC_APP_URL or the Vercel deployment hostname.
  const origin = 'https://fleetinspections.tech'
  return origin + '/api/public/documents/' + token + '?org=' + encodeURIComponent(organizationSlug)
}

function dateKeyInRiyadh(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const part = (type: string) => parts.find((item) => item.type === type)?.value || ''
  return part('year') + '-' + part('month') + '-' + part('day')
}

async function runDocumentExpiryEmailAlerts(organizationSlug: string) {
  const { db } = await import('@/lib/db')
  const settings = await db.settings.findFirst()
  const notificationSettings = settings?.notifications && typeof settings.notifications === 'object'
    ? { ...(settings.notifications as Record<string, unknown>) } : {}
  const parseEmails = (value: unknown) => Array.from(new Set(typeof value === 'string' ? value.split(/[;,\n]+/).map((email) => email.trim().toLowerCase()).filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) : []))
  const recipients = parseEmails(notificationSettings.documentExpiryEmail)
  const ccRecipients = parseEmails(notificationSettings.documentExpiryEmailCc).filter((email) => !recipients.includes(email))
  const bccRecipients = parseEmails(notificationSettings.documentExpiryEmailBcc).filter((email) => !recipients.includes(email) && !ccRecipients.includes(email))
  if (!recipients.length || notificationSettings.documentExpiryEmailVerified !== true) return { status: 'disabled', sent: 0 }
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not configured')

  const todayKey = dateKeyInRiyadh()
  const requiredTruckDocumentTypes = ['Fire extinguisher', 'Operation card', 'Istimara', 'Insurance', 'Fahas']
  const [documents, trucks, drivers] = await Promise.all([
    db.vehicleDocument.findMany({
      where: { validUntil: { not: null } },
      select: {
        id: true, title: true, documentType: true, validUntil: true, fileName: true, shareToken: true, shareExpiresAt: true,
        truck: { select: { licensePlate: true, make: true, model: true } },
        trailer: { select: { number: true } }, driver: { select: { name: true } },
        vehicle: { select: { vehicleNumber: true } },
      },
    }),
    db.truck.findMany({
      where: { isDeleted: false },
      select: {
        id: true, licensePlate: true, make: true, model: true,
        vehicleDocuments: { where: { documentType: { in: requiredTruckDocumentTypes } }, select: { documentType: true } },
      },
    }),
    db.driver.findMany({
      where: { isActive: true, isDeleted: false },
      select: { id: true, name: true, vehicleDocuments: { where: { documentType: 'Driver card' }, select: { id: true } } },
    }),
  ])
  const today = Date.parse(todayKey + 'T00:00:00Z')
  const dueDocuments: any[] = documents.flatMap((document: any) => {
    if (!document.validUntil) return []
    const expiryKey = document.validUntil.toISOString().slice(0, 10)
    const daysLeft = Math.round((Date.parse(expiryKey + 'T00:00:00Z') - today) / 86400000)
    // Include all overdue documents and every document expiring in the next 30 days.
    if (daysLeft > 30) return []
    const owner = document.truck ? 'Truck ' + document.truck.licensePlate + ' (' + [document.truck.make, document.truck.model].filter(Boolean).join(' ') + ')'
      : document.trailer ? 'Trailer ' + document.trailer.number
      : document.driver ? 'Driver ' + document.driver.name
      : document.vehicle ? 'Vehicle ' + document.vehicle.vehicleNumber : 'Fleet record'
    const timing = daysLeft > 0 ? 'expires in ' + daysLeft + ' day' + (daysLeft === 1 ? '' : 's')
      : daysLeft === 0 ? 'expires today' : 'overdue by ' + Math.abs(daysLeft) + ' days'
    return [{
      id: document.id, title: document.title, documentType: document.documentType, owner,
      expiryKey, daysLeft, timing, fileName: document.fileName,
      shareToken: document.shareToken, shareExpiresAt: document.shareExpiresAt,
    }]
  })

  const missingDocuments = [
    ...trucks.flatMap((truck) => requiredTruckDocumentTypes
      .filter((type) => !truck.vehicleDocuments.some((document: any) => document.documentType === type))
      .map((type) => ({
        title: type, documentType: type,
        owner: 'Truck ' + truck.licensePlate + ' (' + [truck.make, truck.model].filter(Boolean).join(' ') + ')',
        expiryKey: '—', daysLeft: -1, timing: 'missing document', missing: true,
      }))),
    ...drivers.filter((driver) => driver.vehicleDocuments.length === 0).map((driver) => ({
      title: 'Driver card', documentType: 'Driver card',
      owner: 'Driver ' + driver.name, expiryKey: '—', daysLeft: -1,
      timing: 'missing document', missing: true,
    })),
  ]
  dueDocuments.push(...missingDocuments)
  dueDocuments.sort((a, b) => a.daysLeft - b.daysLeft || a.owner.localeCompare(b.owner))

  // Fingerprint only the underlying alert state, not the changing days-left value.
  // This prevents an identical expiry/missing-document digest from being emailed every morning.
  const digestFingerprint = JSON.stringify(dueDocuments
    .map((document: any) => ({
      id: document.id || null,
      owner: document.id ? null : document.owner,
      documentType: document.documentType,
      expiryKey: document.expiryKey,
      missing: Boolean(document.missing),
    }))
    .sort((a: any, b: any) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
  if (notificationSettings.documentExpiryDigestFingerprint === digestFingerprint) {
    return { status: 'unchanged-since-last-email', sent: 0, included: dueDocuments.length }
  }

  for (const document of dueDocuments as any[]) {
    if (!document.missing) document.shareUrl = await documentShareUrl(db, organizationSlug, document)
  }

  if (!dueDocuments.length) {
    if (settings) await db.settings.update({
      where: { id: settings.id },
      data: {
        notifications: {
          ...notificationSettings,
          documentExpiryDigestDate: todayKey,
          documentExpiryDigestFingerprint: '',
        } as any,
      },
    })
    return { status: 'no-current-alerts', sent: 0, checked: documents.length, missing: 0 }
  }

  const rows = dueDocuments.map((document) =>
    '<tr><td style="padding:8px;border-bottom:1px solid #e5e7eb">' + escapeHtml(document.title) +
    '<br><small>' + escapeHtml(document.documentType) + '</small></td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' +
    escapeHtml(document.owner) + '</td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' + escapeHtml(document.expiryKey) +
    '</td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' + escapeHtml(document.timing) +
    '</td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' +
    (document.shareUrl ? '<a href="' + escapeHtml(document.shareUrl) + '">View document</a>' : document.missing ? 'Not uploaded' : 'No file') +
    '</td></tr>'
  ).join('')
  const resend = new Resend(process.env.RESEND_API_KEY)
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM || 'Fleet Manager <onboarding@resend.dev>',
    to: recipients,
    ...(ccRecipients.length ? { cc: ccRecipients } : {}),
    ...(bccRecipients.length ? { bcc: bccRecipients } : {}),
    subject: 'Fleet document expiry summary — ' + dueDocuments.length + ' document' + (dueDocuments.length === 1 ? '' : 's'),
    html: '<div style="font-family:Arial,sans-serif;max-width:900px;margin:auto;color:#172033"><h2>Fleet document expiry summary</h2><p>These documents are expired or due to expire within 30 days. This summary includes all matching records, not just specific reminder milestones.</p><p><b>Automatic notifications are now enabled:</b> From now on, this email address will receive automatic email notifications about document expirations, helping you renew documents before they expire. Please review the alerts and take action promptly.</p><p><b>Documents requiring attention:</b> ' + dueDocuments.length + '</p><table style="width:100%;border-collapse:collapse;text-align:left"><thead><tr><th style="padding:8px">Document</th><th style="padding:8px">Vehicle / owner</th><th style="padding:8px">Expiry date</th><th style="padding:8px">Status</th><th style="padding:8px">File</th></tr></thead><tbody>' + rows + '</tbody></table><p>Please renew expired or soon-to-expire documents and update Fleet Manager Pro.</p></div>',
  })
  if (error) {
    console.error('Resend rejected document-expiry summary')
    throw new Error('Resend rejected document-expiry summary')
  }
  if (settings) await db.settings.update({
    where: { id: settings.id },
    data: {
      notifications: {
        ...notificationSettings,
        documentExpiryDigestDate: todayKey,
        documentExpiryDigestFingerprint: digestFingerprint,
      } as any,
    },
  })
  return { status: 'completed', sent: 1, checked: documents.length, included: dueDocuments.length, missing: missingDocuments.length }
}

async function runDocumentAndDriverChangeEmailAlerts(organizationSlug: string) {
  const { db } = await import('@/lib/db')
  const settings = await db.settings.findFirst()
  const notificationSettings = settings?.notifications && typeof settings.notifications === 'object'
    ? { ...(settings.notifications as Record<string, unknown>) } : {}
  const parseEmails = (value: unknown) => Array.from(new Set(typeof value === 'string' ? value.split(/[;,\n]+/).map((email) => email.trim().toLowerCase()).filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) : []))
  const recipients = parseEmails(notificationSettings.documentExpiryEmail)
  const ccRecipients = parseEmails(notificationSettings.documentExpiryEmailCc).filter((email) => !recipients.includes(email))
  const bccRecipients = parseEmails(notificationSettings.documentExpiryEmailBcc).filter((email) => !recipients.includes(email) && !ccRecipients.includes(email))
  if (!recipients.length || notificationSettings.documentExpiryEmailVerified !== true) return { status: 'disabled', sent: 0 }
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not configured')

  const cutoff = new Date()
  const savedCursor = typeof notificationSettings.documentChangeEmailCursor === 'string'
    ? new Date(notificationSettings.documentChangeEmailCursor) : null
  const since = savedCursor && !Number.isNaN(savedCursor.getTime())
    ? savedCursor : new Date(cutoff.getTime() - 60 * 60 * 1000)

  const [documents, drivers] = await Promise.all([
    db.vehicleDocument.findMany({
      where: { updatedAt: { gt: since, lte: cutoff } },
      select: {
        id: true, title: true, documentType: true, validFrom: true, validUntil: true, updatedAt: true, fileName: true, shareToken: true, shareExpiresAt: true,
        truck: { select: { licensePlate: true } },
        trailer: { select: { number: true } },
        driver: { select: { name: true } },
        vehicle: { select: { vehicleNumber: true } },
      },
      orderBy: { updatedAt: 'asc' },
    }),
    db.driver.findMany({
      where: { updatedAt: { gt: since, lte: cutoff }, isDeleted: false },
      select: { id: true, name: true, phone: true, updatedAt: true, createdAt: true },
      orderBy: { updatedAt: 'asc' },
    }),
  ])

  const documentChanges = await Promise.all(documents.map(async (document) => {
    const owner = document.truck ? 'Truck ' + document.truck.licensePlate
      : document.trailer ? 'Trailer ' + document.trailer.number
      : document.driver ? 'Driver ' + document.driver.name
      : document.vehicle ? 'Vehicle ' + document.vehicle.vehicleNumber
      : 'Fleet record'
    const details = [
      'Type: ' + document.documentType,
      document.validFrom ? 'Valid from: ' + document.validFrom.toISOString().slice(0, 10) : null,
      document.validUntil ? 'Expires: ' + document.validUntil.toISOString().slice(0, 10) : null,
    ].filter(Boolean).join(' · ')
    return {
      date: document.updatedAt.toISOString(),
      kind: 'Vehicle document added/updated',
      item: document.title,
      owner,
      details,
      shareUrl: document.fileName ? await documentShareUrl(db, organizationSlug, document) : null,
    }
  }))
  const driverChanges = drivers.map((driver) => ({
    date: driver.updatedAt.toISOString(),
    kind: driver.createdAt.getTime() === driver.updatedAt.getTime() ? 'Driver added' : 'Driver edited',
    item: driver.name,
    owner: 'Driver record',
    details: driver.phone ? 'Phone: ' + driver.phone : 'Driver details updated',
    shareUrl: null,
  }))
  const changes = [...documentChanges, ...driverChanges].sort((a, b) => a.date.localeCompare(b.date))

  if (!changes.length) {
    if (settings) await db.settings.update({
      where: { id: settings.id },
      data: { notifications: { ...notificationSettings, documentChangeEmailCursor: cutoff.toISOString() } as any },
    })
    return { status: 'no-changes', sent: 0, checkedDocuments: documents.length, checkedDrivers: drivers.length }
  }

  const rows = changes.map((change) =>
    '<tr><td style="padding:8px;border-bottom:1px solid #e5e7eb">' + escapeHtml(change.kind) +
    '</td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' + escapeHtml(change.item) +
    '<br><small>' + escapeHtml(change.details) + '</small></td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' +
    escapeHtml(change.owner) + '</td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' +
    escapeHtml(change.date.replace('T', ' ').slice(0, 16) + ' UTC') + '</td><td style="padding:8px;border-bottom:1px solid #e5e7eb">' + (change.shareUrl ? '<a href="' + escapeHtml(change.shareUrl) + '">View document</a><br><small>Link expires in 90 days</small>' : '—') + '</td></tr>'
  ).join('')
  const resend = new Resend(process.env.RESEND_API_KEY)
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM || 'Fleet Manager <onboarding@resend.dev>',
    to: recipients,
    ...(ccRecipients.length ? { cc: ccRecipients } : {}),
    ...(bccRecipients.length ? { bcc: bccRecipients } : {}),
    subject: 'Fleet Manager: ' + changes.length + ' fleet record change' + (changes.length === 1 ? '' : 's'),
    html: '<div style="font-family:Arial,sans-serif;max-width:1000px;margin:auto;color:#172033"><h2>Fleet record change summary</h2><p>The system detected vehicle document and driver record changes since the previous scheduled check.</p><p><b>Changes detected:</b> ' + changes.length + '</p><table style="width:100%;border-collapse:collapse;text-align:left"><thead><tr><th style="padding:8px">Change</th><th style="padding:8px">Record / details</th><th style="padding:8px">Owner</th><th style="padding:8px">Updated (UTC)</th><th style="padding:8px">File</th></tr></thead><tbody>' + rows + '</tbody></table><p>This is an automatic scheduled summary from Fleet Manager.</p></div>',
  })
  if (error) {
    console.error('Resend rejected driver/document change summary')
    throw new Error('Resend rejected driver/document change summary')
  }
  if (settings) await db.settings.update({
    where: { id: settings.id },
    data: { notifications: { ...notificationSettings, documentChangeEmailCursor: cutoff.toISOString() } as any },
  })
  return { status: 'completed', sent: 1, changes: changes.length, documents: documents.length, drivers: drivers.length }
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET is not configured.' }, { status: 503 })
  if (request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const organizationModel = (controlDb as any).organization
    const organizations = await organizationModel.findMany({ where: { status: 'ACTIVE' }, orderBy: { createdAt: 'asc' } })
    const targets = organizations.length ? organizations : [await getPrimaryOrganization()]
    const results = []
    const errors = []
    for (const organization of targets) {
      try {
        const result = await withOrganization(organization, async () => {
          const notifications = await NotificationService.runNotificationChecks()
          const documentExpiry = await runDocumentExpiryEmailAlerts(organization.slug)
          const documentAndDriverChanges = await runDocumentAndDriverChangeEmailAlerts(organization.slug)
          return { ...notifications, documentExpiry, documentAndDriverChanges }
        })
        results.push({ organization: organization.slug, ...result })
      } catch (error) {
        errors.push({ organization: organization.slug, error: error instanceof Error ? error.message : 'Notification checks failed' })
      }
    }
    return NextResponse.json({ success: errors.length === 0, organizations: results, errors }, { status: errors.length ? 207 : 200 })
  } catch (error) {
    console.error('Scheduled notification checks failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Scheduled notification checks failed.' }, { status: 500 })
  }
}
