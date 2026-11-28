type VehicleDocumentOwner = {
  truckId?: string | null
  trailerId?: string | null
  driverId?: string | null
  vehicleId?: string | null
}

/**
 * Confirm that a vehicle document still belongs to a live parent record in
 * the currently selected organization database. The request-aware db proxy
 * guarantees these lookups stay inside the caller's tenant.
 */
export async function vehicleDocumentOwnerExists(client: any, owner: VehicleDocumentOwner): Promise<boolean> {
  const references = [
    owner.truckId ? { kind: 'truck' as const, id: owner.truckId } : null,
    owner.trailerId ? { kind: 'trailer' as const, id: owner.trailerId } : null,
    owner.driverId ? { kind: 'driver' as const, id: owner.driverId } : null,
    owner.vehicleId ? { kind: 'vehicle' as const, id: owner.vehicleId } : null,
  ].filter((value): value is NonNullable<typeof value> => value !== null)

  // Ambiguous or orphaned ownership must fail closed rather than serve bytes.
  if (references.length !== 1) return false
  const reference = references[0]

  if (reference.kind === 'truck') {
    return Boolean(await client.truck.findFirst({
      where: { id: reference.id, isDeleted: false },
      select: { id: true },
    }))
  }
  if (reference.kind === 'trailer') {
    return Boolean(await client.trailer.findFirst({
      where: { id: reference.id, isDeleted: false },
      select: { id: true },
    }))
  }
  if (reference.kind === 'driver') {
    return Boolean(await client.driver.findFirst({
      where: { id: reference.id, isActive: true, isDeleted: false },
      select: { id: true },
    }))
  }
  return Boolean(await client.fleetVehicle.findFirst({
    where: { id: reference.id },
    select: { id: true },
  }))
}
