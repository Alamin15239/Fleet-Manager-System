import { NextRequest, NextResponse } from 'next/server'
import { db, findOrganizationBySlug, withOrganization } from '@/lib/db'
import { verifyJobCardShareToken } from '@/lib/job-card-share'
import { exposeJobCardStoragePointers } from '@/lib/job-card-share-storage'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const token = request.nextUrl.searchParams.get('token') || ''
  const organizationSlug = request.nextUrl.searchParams.get('org') || ''
  if (!organizationSlug || !verifyJobCardShareToken(id, organizationSlug, token)) {
    return NextResponse.json({ error: 'This job-card link is invalid' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }

  try {
    const organization = await findOrganizationBySlug(organizationSlug)
    return await withOrganization(organization, async () => {
    const [jobCard, company] = await Promise.all([
      db.workshopJobCard.findUnique({
        where: { id },
        select: {
          id: true,
          jobNumber: true,
          truckId: true,
          trailerId: true,
          serviceDate: true,
          odometerKm: true,
          serviceType: true,
          priority: true,
          reportedIssue: true,
          technicianName: true,
          driverName: true,
          status: true,
          nextServiceOdometer: true,
          nextServiceDate: true,
          notes: true,
          items: true,
          checklist: true,
          technicianSignature: true,
          supervisorSignature: true,
          driverSignature: true,
          truck: { select: { id: true, make: true, model: true, year: true, vin: true, licensePlate: true } },
          trailer: { select: { id: true, number: true } }
        }
      }),
      db.settings.findFirst({ select: { companyName: true, companyAddress: true, companyPhone: true, companyEmail: true } })
    ])

    if (!jobCard) return NextResponse.json({ error: 'Job card not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    return NextResponse.json({ jobCard: exposeJobCardStoragePointers(jobCard, id, organizationSlug, token), company }, { headers: { 'Cache-Control': 'no-store' } })
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'Organization was not found or is not ready') {
      return NextResponse.json({ error: error.message }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    return NextResponse.json({ error: 'Unable to load this job card' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
