import { vehicleDocumentOwnerExists } from '@/lib/vehicle-document-access'

function makeClient() {
  return {
    truck: { findFirst: jest.fn() },
    trailer: { findFirst: jest.fn() },
    driver: { findFirst: jest.fn() },
    fleetVehicle: { findFirst: jest.fn() },
  }
}

describe('vehicle document parent access', () => {
  it('requires an active truck parent', async () => {
    const client = makeClient()
    client.truck.findFirst.mockResolvedValue({ id: 'truck-1' })
    await expect(vehicleDocumentOwnerExists(client, { truckId: 'truck-1' })).resolves.toBe(true)
    expect(client.truck.findFirst).toHaveBeenCalledWith({
      where: { id: 'truck-1', isDeleted: false },
      select: { id: true },
    })
  })

  it('requires an active trailer parent', async () => {
    const client = makeClient()
    client.trailer.findFirst.mockResolvedValue(null)
    await expect(vehicleDocumentOwnerExists(client, { trailerId: 'trailer-1' })).resolves.toBe(false)
  })

  it('requires a live driver parent', async () => {
    const client = makeClient()
    client.driver.findFirst.mockResolvedValue({ id: 'driver-1' })
    await expect(vehicleDocumentOwnerExists(client, { driverId: 'driver-1' })).resolves.toBe(true)
    expect(client.driver.findFirst).toHaveBeenCalledWith({
      where: { id: 'driver-1', isActive: true, isDeleted: false },
      select: { id: true },
    })
  })

  it('supports legacy fleet vehicle ownership', async () => {
    const client = makeClient()
    client.fleetVehicle.findFirst.mockResolvedValue({ id: 'vehicle-1' })
    await expect(vehicleDocumentOwnerExists(client, { vehicleId: 'vehicle-1' })).resolves.toBe(true)
  })

  it('rejects missing, ambiguous, and orphaned owners', async () => {
    const client = makeClient()
    await expect(vehicleDocumentOwnerExists(client, {})).resolves.toBe(false)
    await expect(vehicleDocumentOwnerExists(client, { truckId: 'truck-1', trailerId: 'trailer-1' })).resolves.toBe(false)
    client.truck.findFirst.mockResolvedValue(null)
    await expect(vehicleDocumentOwnerExists(client, { truckId: 'deleted-truck' })).resolves.toBe(false)
  })
})
