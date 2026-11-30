import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { controlDb } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { parseUserAgent } from '@/lib/device-tracking'

export const dynamic = 'force-dynamic'

const clean = (value: unknown, max = 500) => typeof value === 'string' ? value.slice(0, max) : ''

function getIp(request: NextRequest) {
  const candidates = [
    request.headers.get('cf-connecting-ip'),
    request.headers.get('x-real-ip'),
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
  ]
  return candidates.find(Boolean)?.slice(0, 64) || null
}

function headerValue(request: NextRequest, names: string[]) {
  for (const name of names) {
    const value = request.headers.get(name)
    if (value) {
      try { return decodeURIComponent(value).slice(0, 120) } catch { return value.slice(0, 120) }
    }
  }
  return null
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const visitorId = clean(body.visitorId, 100)
    const sessionId = clean(body.sessionId, 100)
    const domain = clean(body.domain || request.nextUrl.hostname, 253).toLowerCase()
    const pagePath = clean(body.pagePath, 1000)
    const eventType = body.eventType === 'heartbeat' ? 'heartbeat' : 'pageview'
    const isIdle = body.isIdle === true

    if (!/^[a-zA-Z0-9_-]{12,100}$/.test(visitorId) ||
        !/^[a-zA-Z0-9_-]{12,100}$/.test(sessionId) ||
        !pagePath.startsWith('/') || pagePath.startsWith('//')) {
      return NextResponse.json({ success: false }, { status: 400 })
    }

    let userId: string | null = null
    try {
      const user = await requireAuth(request)
      userId = user.id
    } catch {
      // Anonymous public visitors are intentionally supported.
    }

    const userAgent = clean(request.headers.get('user-agent'), 1000)
    const device = parseUserAgent(userAgent)
    const ipAddress = getIp(request)
    const location = {
      country: headerValue(request, ['x-vercel-ip-country', 'cf-ipcountry']),
      region: headerValue(request, ['x-vercel-ip-country-region', 'x-vercel-ip-region']),
      city: headerValue(request, ['x-vercel-ip-city', 'cf-ipcity']),
      timezone: headerValue(request, ['x-vercel-ip-timezone']),
      latitude: headerValue(request, ['x-vercel-ip-latitude']) ? Number(headerValue(request, ['x-vercel-ip-latitude'])) : null,
      longitude: headerValue(request, ['x-vercel-ip-longitude']) ? Number(headerValue(request, ['x-vercel-ip-longitude'])) : null,
    }
    const isBot = /bot|crawler|spider|slurp|headless|preview/i.test(userAgent)

    // Atomic SQL upsert: the Prisma 8 compatibility layer does not implement
    // Prisma's { increment: 1 } update operator. The database compares the
    // last recorded path and increments pageViews exactly once per new path.
    const visitorPayload = JSON.stringify({
      id: `visitor_${randomUUID()}`,
      visitorId,
      sessionId,
      domain,
      userId,
      pagePath,
      eventType,
      referrer: clean(body.referrer, 1000) || null,
      source: clean(body.source, 200) || null,
      medium: clean(body.medium, 200) || null,
      campaign: clean(body.campaign, 200) || null,
      ipAddress,
      country: location.country,
      region: location.region,
      city: location.city,
      timezone: location.timezone,
      latitude: location.latitude,
      longitude: location.longitude,
      userAgent,
      browser: device.browser,
      os: device.os,
      deviceType: device.deviceType,
      isBot,
      isIdle,
    })

    // Send one explicitly typed JSONB parameter. This avoids PostgreSQL's
    // ambiguous positional parameter inference in Prisma's raw SQL adapter.
    await (controlDb as any).$executeRawUnsafe(
      `WITH input AS (
        SELECT * FROM jsonb_to_record($1::jsonb) AS x(
          id text, "visitorId" text, "sessionId" text, domain text,
          "userId" text, "pagePath" text, "eventType" text,
          referrer text, source text, medium text, campaign text,
          "ipAddress" text, country text, region text, city text, timezone text,
          latitude double precision, longitude double precision,
          "userAgent" text, browser text, os text, "deviceType" text,
          "isBot" boolean, "isIdle" boolean
        )
      )
      INSERT INTO "website_visitor_sessions" (
        "id","visitorId","sessionId","domain","userId","pagePath","pages",
        "referrer","source","medium","campaign","ipAddress","country","region",
        "city","timezone","latitude","longitude","userAgent","browser","os",
        "deviceType","startedAt","lastSeenAt","endedAt","pageViews","isBot","isIdle"
      )
      SELECT
        i.id,i."visitorId",i."sessionId",i.domain,NULLIF(i."userId",''),i."pagePath",
        CASE WHEN i."eventType"='pageview'
          THEN jsonb_build_array(jsonb_build_object('path',i."pagePath",'at',CURRENT_TIMESTAMP::text))
          ELSE '[]'::jsonb END,
        i.referrer,i.source,i.medium,i.campaign,i."ipAddress",i.country,i.region,
        i.city,i.timezone,i.latitude,i.longitude,i."userAgent",i.browser,i.os,
        i."deviceType",CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,
        CASE WHEN i."eventType"='pageview' THEN 1 ELSE 0 END,i."isBot",i."isIdle"
      FROM input i
      ON CONFLICT ("sessionId") DO UPDATE SET
        "visitorId"=EXCLUDED."visitorId",
        "domain"=EXCLUDED."domain",
        "userId"=COALESCE(EXCLUDED."userId","website_visitor_sessions"."userId"),
        "pagePath"=EXCLUDED."pagePath",
        "pages"=CASE
          WHEN EXCLUDED."pageViews"=1 AND COALESCE("website_visitor_sessions"."pages"->-1->>'path','') <> EXCLUDED."pagePath"
          THEN (
            SELECT COALESCE(jsonb_agg(p.page ORDER BY p.ordinality),'[]'::jsonb)
            FROM jsonb_array_elements(
              "website_visitor_sessions"."pages" ||
              jsonb_build_array(jsonb_build_object('path',EXCLUDED."pagePath",'at',EXCLUDED."lastSeenAt"::text))
            ) WITH ORDINALITY AS p(page,ordinality)
            WHERE p.ordinality > GREATEST(jsonb_array_length(
              "website_visitor_sessions"."pages" ||
              jsonb_build_array(jsonb_build_object('path',EXCLUDED."pagePath",'at',EXCLUDED."lastSeenAt"::text))
            ) - 100,0)
          )
          ELSE "website_visitor_sessions"."pages"
        END,
        "referrer"=COALESCE(EXCLUDED."referrer","website_visitor_sessions"."referrer"),
        "source"=COALESCE(EXCLUDED."source","website_visitor_sessions"."source"),
        "medium"=COALESCE(EXCLUDED."medium","website_visitor_sessions"."medium"),
        "campaign"=COALESCE(EXCLUDED."campaign","website_visitor_sessions"."campaign"),
        "ipAddress"=COALESCE(EXCLUDED."ipAddress","website_visitor_sessions"."ipAddress"),
        "country"=COALESCE(EXCLUDED."country","website_visitor_sessions"."country"),
        "region"=COALESCE(EXCLUDED."region","website_visitor_sessions"."region"),
        "city"=COALESCE(EXCLUDED."city","website_visitor_sessions"."city"),
        "timezone"=COALESCE(EXCLUDED."timezone","website_visitor_sessions"."timezone"),
        "latitude"=COALESCE(EXCLUDED."latitude","website_visitor_sessions"."latitude"),
        "longitude"=COALESCE(EXCLUDED."longitude","website_visitor_sessions"."longitude"),
        "userAgent"=COALESCE(EXCLUDED."userAgent","website_visitor_sessions"."userAgent"),
        "browser"=COALESCE(EXCLUDED."browser","website_visitor_sessions"."browser"),
        "os"=COALESCE(EXCLUDED."os","website_visitor_sessions"."os"),
        "deviceType"=COALESCE(EXCLUDED."deviceType","website_visitor_sessions"."deviceType"),
        "lastSeenAt"=EXCLUDED."lastSeenAt",
        "endedAt"=NULL,
        "pageViews"="website_visitor_sessions"."pageViews" +
          CASE WHEN EXCLUDED."pageViews"=1 AND COALESCE("website_visitor_sessions"."pages"->-1->>'path','') <> EXCLUDED."pagePath" THEN 1 ELSE 0 END,
        "isBot"=EXCLUDED."isBot",
        "isIdle"=EXCLUDED."isIdle"`,
      visitorPayload
    )

    return NextResponse.json({ success: true }, {
      headers: { 'Cache-Control': 'no-store' }
    })
  } catch (error) {
    console.error('Visitor tracking error:', error)
    return NextResponse.json({ success: false }, { status: 200 })
  }
}
