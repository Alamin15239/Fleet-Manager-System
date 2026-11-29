import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { controlDb } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const admin = await requireAdmin(request)
    // Visitor sessions live in the shared control database, not a tenant DB.
    // Only the primary-organization administrator may inspect this platform-wide data.
    if (!admin.isPrimaryOrganization) {
      return NextResponse.json({ error: 'Platform administrator access required' }, {
        status: 403,
        headers: { 'Cache-Control': 'private, no-store' }
      })
    }
    const { searchParams } = new URL(request.url)
    const domain = searchParams.get('domain')
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const liveSince = new Date(Date.now() - 2 * 60 * 1000)
    const where: any = { startedAt: { gte: since } }
    if (domain && domain !== 'all') where.domain = domain

    // Headline metrics always describe human traffic. The Include bots
    // checkbox only changes the activity ledger, not the human KPI cards.
    const humanWhere = { ...where, isBot: false }
    const [recent, totalToday, liveNow, uniqueVisitors, pageViewTotals] = await Promise.all([
      (controlDb as any).websiteVisitorSession.findMany({
        where,
        orderBy: { lastSeenAt: 'desc' },
        take: 150,
      }),
      (controlDb as any).websiteVisitorSession.count({
        where: { ...humanWhere, startedAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } }
      }),
      (controlDb as any).websiteVisitorSession.count({
        where: { ...humanWhere, lastSeenAt: { gte: liveSince } }
      }),
      (controlDb as any).websiteVisitorSession.findMany({
        where: humanWhere, distinct: ['visitorId'], select: { visitorId: true }
      }),
      (controlDb as any).websiteVisitorSession.aggregate({
        where: humanWhere, _sum: { pageViews: true }
      }),
    ])

    const humanSessions = recent.filter((session: any) => !session.isBot)
    const countries = new Map<string, number>()
    const pages = new Map<string, number>()
    for (const session of humanSessions) {
      const country = session.country || 'Unknown'
      countries.set(country, (countries.get(country) || 0) + 1)
      for (const page of Array.isArray(session.pages) ? session.pages : []) {
        const path = typeof page?.path === 'string' ? page.path : ''
        if (path) pages.set(path, (pages.get(path) || 0) + 1)
      }
    }

    const sessions = recent.map((session: any) => ({
      id: session.id, visitorId: session.visitorId, domain: session.domain,
      userId: session.userId, type: session.userId ? 'Registered user' : 'Anonymous visitor',
      pagePath: session.pagePath, pages: session.pages,
      referrer: session.referrer, source: session.source, medium: session.medium,
      campaign: session.campaign, ipAddress: session.ipAddress,
      country: session.country, region: session.region, city: session.city,
      timezone: session.timezone, browser: session.browser, os: session.os,
      deviceType: session.deviceType, startedAt: session.startedAt,
      lastSeenAt: session.lastSeenAt, pageViews: session.pageViews,
      isBot: session.isBot, isIdle: session.isIdle,
      status: session.isBot ? 'Bot' : session.lastSeenAt >= liveSince ? (session.isIdle ? 'Idle' : 'Active') :
        session.lastSeenAt >= new Date(Date.now() - 15 * 60 * 1000) ? 'Idle' : 'Inactive',
      durationSeconds: Math.max(0, Math.floor(((session.endedAt || session.lastSeenAt).getTime() - session.startedAt.getTime()) / 1000)),
    }))

    return NextResponse.json({
      success: true,
      stats: {
        liveNow, totalToday, uniqueVisitors: uniqueVisitors.length,
        pageViews: Number(pageViewTotals?._sum?.pageViews || 0),
      },
      countries: [...countries.entries()].map(([country, count]) => ({ country, count })).sort((a, b) => b.count - a.count).slice(0, 10),
      topPages: [...pages.entries()].map(([page, views]) => ({ page, views })).sort((a, b) => b.views - a.views).slice(0, 10),
      sessions,
      updatedAt: new Date().toISOString(),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const status = message === 'Insufficient permissions' ? 403 : 401
    return NextResponse.json({ error: status === 403 ? 'Platform administrator access required' : 'Authentication required' }, {
      status,
      headers: { 'Cache-Control': 'private, no-store' }
    })
  }
}
