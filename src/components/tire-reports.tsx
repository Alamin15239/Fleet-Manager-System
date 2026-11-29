'use client'
import { LocalizedText } from '@/components/localized-text'

import { useState, useEffect } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
  Legend
} from 'recharts'
import { 
  TrendingUp, 
  Package, 
  Truck, 
  Users, 
  Calendar,
  RefreshCw,
  Download,
  Hash,
  Shield,
  Clock
} from 'lucide-react'
import { apiGet } from '@/lib/api'
import { isTireIncludedInAnalytics } from '@/lib/tire-analytics'
import { rowsToCsv } from '@/lib/csv-export'
import { persistGeneratedReport } from '@/lib/generated-report-storage'

interface AnalyticsData {
  summary: {
    totalTires: number
    recentTires: number
    totalVehicles: number
    totalDrivers: number
    tiresWithSerial: number
    serialPercentage: number
    truckTires: number
    trailerTires: number
    newTires: number
    oldTires: number
  }
  tireSizes: Array<{
    tireSize: string
    count: number
    quantity: number
  }>
  byManufacturer: Array<{
    manufacturer: string
    count: number
    quantity: number
  }>
  byOrigin: Array<{
    origin: string
    count: number
    quantity: number
  }>
  byVehicle: Array<{
    plateNumber: string
    count: number
    quantity: number
  }>
  byDriver: Array<{
    driverName: string
    count: number
    quantity: number
  }>
  monthlyData: Array<{
    month: string
    year: number
    count: number
    quantity: number
  }>
  topVehicles: Array<{
    plateNumber: string | null
    trailerNumber: string | null
    driverName: string | null
    tireCount: number
  }>
  topDrivers: Array<{
    driverName: string
    tireCount: number
    recordCount: number
  }>
  vehicleTypes: Array<{
    type: string
    count: number
    percentage: number
  }>
  tireCondition: Array<{
    condition: string
    count: number
    percentage: number
  }>
}

const COLORS = ['#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884D8', '#82CA9D']

export default function TireReports() {
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    fetchAnalytics()
  }, [])

  const fetchAnalytics = async () => {
    try {
      const response = await apiGet('/api/tires/analytics')
      if (response.ok) {
        const data = await response.json()
        setAnalytics(data)
      }
    } catch (error) {
      console.error('Error fetching analytics:', error)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  const handleRefresh = async () => {
    setRefreshing(true)
    await fetchAnalytics()
  }

  const handleExport = async () => {
    if (!analytics) return

    try {
      // Fetch detailed tire data for export
      const tiresResponse = await apiGet('/api/tires?limit=1000')
      const tiresData = tiresResponse.ok ? await tiresResponse.json() : { tires: [] }
      const reportTires = (tiresData.tires || []).filter(isTireIncludedInAnalytics)

      const totalTires = analytics.summary.totalTires
      const share = (quantity: number) => totalTires > 0 ? `${Math.round((quantity / totalTires) * 100)}%` : '0%'
      const rows: unknown[][] = [
        ['TIRE MANAGEMENT ANALYTICS REPORT'],
        ['Generated', new Date().toLocaleString()],
        [],
        ['SUMMARY METRICS', 'Value', 'Details'],
        ['Total Tires', totalTires, 'All tires in system'],
        ['Tires with Serial Numbers', analytics.summary.tiresWithSerial, `${analytics.summary.serialPercentage}% coverage`],
        ['Recent Tires (30 days)', analytics.summary.recentTires, 'Newly added tires'],
        ['Truck Tires', analytics.summary.truckTires, `${share(analytics.summary.truckTires)} of total`],
        ['Trailer Tires', analytics.summary.trailerTires, `${share(analytics.summary.trailerTires)} of total`],
        ['New Tires (<6 months)', analytics.summary.newTires, 'Recently purchased'],
        ['Total Vehicles', analytics.summary.totalVehicles, 'Active vehicles with tires'],
        ['Total Drivers', analytics.summary.totalDrivers, 'Assigned drivers'],
        [],
        ['MANUFACTURER ANALYSIS', 'Record Count', 'Tire Units', 'Market Share %'],
        ...analytics.byManufacturer.map(item => [item.manufacturer, item.count, item.quantity, share(item.quantity)]),
        [],
        ['ORIGIN ANALYSIS', 'Record Count', 'Tire Units', 'Percentage'],
        ...analytics.byOrigin.map(item => [item.origin, item.count, item.quantity, share(item.quantity)]),
        [],
        ['TIRE SIZE ANALYSIS', 'Quantity', 'Usage %', 'Vehicle Type'],
        ...analytics.tireSizes.map(item => [item.tireSize, item.quantity, share(item.quantity), 'Mixed']),
        [],
        ['VEHICLE ANALYSIS', 'Plate/Trailer', 'Driver', 'Tire Units', 'Vehicle Type'],
        ...analytics.topVehicles.map(item => [item.trailerNumber || item.plateNumber || 'N/A', item.driverName || 'Unassigned', item.tireCount, item.trailerNumber ? 'Trailer' : 'Truck']),
        [],
        ['DRIVER ANALYSIS', 'Driver Name', 'Tire Units', 'Records', 'Avg Tires/Record'],
        ...analytics.topDrivers.map(item => [item.driverName, item.tireCount, item.recordCount, item.recordCount > 0 ? (item.tireCount / item.recordCount).toFixed(1) : '0.0']),
        [],
        ['MONTHLY TRENDS', 'Month', 'Tires Added', 'Records Created'],
        ...analytics.monthlyData.map(item => [`${item.month} ${item.year}`, item.quantity, item.count]),
        [],
        ['DETAILED TIRE INVENTORY'],
        ['Tire Size', 'Manufacturer', 'Origin', 'Plate Number', 'Trailer Number', 'Driver', 'Quantity', 'Serial Number', 'Date Added', 'Notes'],
        ...reportTires.map((tire: any) => [tire.tireSize, tire.manufacturer, tire.origin, tire.plateNumber || 'N/A', tire.trailerNumber || 'N/A', tire.driverName || 'N/A', tire.quantity, tire.serialNumber || 'N/A', new Date(tire.createdAt).toLocaleDateString(), tire.notes || 'N/A']),
      ]
      const csvContent = rowsToCsv(rows)

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' })
      const fileName = `tire-analytics-detailed-${new Date().toISOString().split('T')[0]}.csv`
      await persistGeneratedReport({ module: 'tire-report-downloads', fileName, blob })
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.URL.revokeObjectURL(url)
    } catch (error) {
      console.error('Export failed:', error)
    }
  }

  useEffect(() => {
    const handleFleetDataChanged = () => { void fetchAnalytics() }
    window.addEventListener('fleet:data-changed', handleFleetDataChanged)
    return () => window.removeEventListener('fleet:data-changed', handleFleetDataChanged)
  }, [])

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    )
  }

  if (!analytics) {
    return (
      <div className="text-center p-8">
        <p className="text-gray-500"><LocalizedText>No analytics data available</LocalizedText></p>
      </div>
    )
  }


  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold"><LocalizedText>Tire Analytics</LocalizedText></h1>
          <p className="text-muted-foreground text-sm">
            <LocalizedText>Comprehensive tire management insights and reports</LocalizedText>
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={handleRefresh} disabled={refreshing} size="sm">
            <RefreshCw className={`mr-1 sm:mr-2 h-3 w-3 sm:h-4 sm:w-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline"><LocalizedText>Refresh</LocalizedText></span>
          </Button>
          <Button variant="outline" onClick={handleExport} size="sm">
            <Download className="mr-1 sm:mr-2 h-3 w-3 sm:h-4 sm:w-4" />
            <span className="hidden sm:inline"><LocalizedText>Export</LocalizedText></span>
            <span className="sm:hidden"><LocalizedText>CSV</LocalizedText></span>
          </Button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid gap-3 sm:gap-4 grid-cols-2 lg:grid-cols-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium"><LocalizedText>Total Tires</LocalizedText></CardTitle>
            <Package className="h-3 w-3 sm:h-4 sm:w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-bold">{analytics.summary.totalTires.toLocaleString()}</div>
            <p className="text-xs text-muted-foreground">
              <span className="hidden sm:inline"><LocalizedText>Across all vehicles</LocalizedText></span>
              <span className="sm:hidden"><LocalizedText>All vehicles</LocalizedText></span>
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium"><LocalizedText>Serial Tracked</LocalizedText></CardTitle>
            <Hash className="h-3 w-3 sm:h-4 sm:w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-bold">{analytics.summary.tiresWithSerial}</div>
            <p className="text-xs text-muted-foreground">
              {analytics.summary.serialPercentage}% tracked
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium"><LocalizedText>Truck Tires</LocalizedText></CardTitle>
            <Truck className="h-3 w-3 sm:h-4 sm:w-4 text-blue-600" />
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-bold">{analytics.summary.truckTires}</div>
            <p className="text-xs text-muted-foreground">
              {Math.round((analytics.summary.truckTires / analytics.summary.totalTires) * 100)}% of total
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium"><LocalizedText>Trailer Tires</LocalizedText></CardTitle>
            <Package className="h-3 w-3 sm:h-4 sm:w-4 text-orange-600" />
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-bold">{analytics.summary.trailerTires}</div>
            <p className="text-xs text-muted-foreground">
              {Math.round((analytics.summary.trailerTires / analytics.summary.totalTires) * 100)}% of total
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium"><LocalizedText>New Tires</LocalizedText></CardTitle>
            <Shield className="h-3 w-3 sm:h-4 sm:w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-bold">{analytics.summary.newTires}</div>
            <p className="text-xs text-muted-foreground">
              &lt; 6 months old
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium"><LocalizedText>Recent</LocalizedText></CardTitle>
            <Calendar className="h-3 w-3 sm:h-4 sm:w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-bold">{analytics.summary.recentTires}</div>
            <p className="text-xs text-muted-foreground">
              <LocalizedText>Last 30 days</LocalizedText>
            </p>
          </CardContent>
        </Card>
      </div>

      {/* New Analytics Charts */}
      <div className="grid gap-4 lg:grid-cols-3">
        {/* Vehicle Type Distribution */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Vehicle Type Distribution</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie
                  data={analytics.vehicleTypes}
                  cx="50%"
                  cy="50%"
                  labelLine={false}
                  label={({ type, percentage }) => `${type}: ${percentage}%`}
                  outerRadius={60}
                  fill="#8884d8"
                  dataKey="count"
                >
                  <Cell fill="#3b82f6" />
                  <Cell fill="#f97316" />
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Tire Condition */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Tire Age Distribution</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={analytics.tireCondition}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="condition" angle={-45} textAnchor="end" height={80} fontSize={10} />
                <YAxis />
                <Tooltip />
                <Bar dataKey="count" fill="#10b981" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Top Tire Sizes */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Popular Tire Sizes</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {analytics.tireSizes.slice(0, 6).map((size, index) => (
                <div key={size.tireSize} className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <div className="w-2 h-2 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }}></div>
                    <span className="text-sm font-medium">{size.tireSize}</span>
                  </div>
                  <Badge variant="secondary" className="text-xs">
                    {size.quantity}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Monthly Trends */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Monthly Tire Addition Trends</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <LineChart data={analytics.monthlyData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="month" />
                <YAxis />
                <Tooltip />
                <Legend />
                <Line 
                  type="monotone" 
                  dataKey="quantity" 
                  stroke="#8884d8" 
                  strokeWidth={2}
                  name="Tires Added"
                />
                <Line 
                  type="monotone" 
                  dataKey="count" 
                  stroke="#82ca9d" 
                  strokeWidth={2}
                  name="Records Created"
                />
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Manufacturer Distribution */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Tires by Manufacturer</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={analytics.byManufacturer.slice(0, 10)}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="manufacturer" angle={-45} textAnchor="end" height={80} />
                <YAxis />
                <Tooltip />
                <Bar dataKey="quantity" fill="#8884d8" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Origin Distribution with Enhanced Design */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Tires by Origin</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <ResponsiveContainer width="100%" height={200}>
                <PieChart>
                  <Pie
                    data={analytics.byOrigin}
                    cx="50%"
                    cy="50%"
                    labelLine={false}
                    outerRadius={60}
                    fill="#8884d8"
                    dataKey="quantity"
                  >
                    {analytics.byOrigin.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
              <div className="grid grid-cols-2 gap-2">
                {analytics.byOrigin.map((item, index) => (
                  <div key={item.origin} className="flex items-center space-x-2">
                    <div className="w-3 h-3 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }}></div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{item.origin}</div>
                      <div className="text-xs text-muted-foreground">{item.quantity} tires</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Top Performers */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Top Vehicles */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Top Vehicles by Tire Count</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {analytics.topVehicles.slice(0, 8).map((vehicle, index) => (
                <div key={vehicle.trailerNumber ? `trailer-${vehicle.trailerNumber}` : `truck-${vehicle.plateNumber || index}`} className="flex items-center justify-between">
                  <div className="flex items-center space-x-2 sm:space-x-3 min-w-0 flex-1">
                    <div className="flex items-center justify-center w-6 h-6 sm:w-8 sm:h-8 bg-primary/10 rounded-full flex-shrink-0">
                      <span className="text-xs sm:text-sm font-medium">{index + 1}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-sm truncate">
                        {vehicle.trailerNumber ? `Trailer ${vehicle.trailerNumber}` : `Truck ${vehicle.plateNumber || ''}`}
                      </div>
                      <div className="text-xs text-muted-foreground truncate">
                        {vehicle.driverName || (vehicle.trailerNumber ? 'Trailer tire records' : 'Truck tire records')}
                      </div>
                    </div>
                  </div>
                  <Badge variant="secondary" className="text-xs flex-shrink-0">
                    {vehicle.tireCount}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Top Drivers */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Top Drivers by Tire Count</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {analytics.topDrivers.slice(0, 8).map((driver, index) => (
                <div key={driver.driverName} className="flex items-center justify-between">
                  <div className="flex items-center space-x-2 sm:space-x-3 min-w-0 flex-1">
                    <div className="flex items-center justify-center w-6 h-6 sm:w-8 sm:h-8 bg-primary/10 rounded-full flex-shrink-0">
                      <span className="text-xs sm:text-sm font-medium">{index + 1}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-sm truncate">{driver.driverName}</div>
                      <div className="text-xs text-muted-foreground">
                        {driver.recordCount} records
                      </div>
                    </div>
                  </div>
                  <Badge variant="secondary" className="text-xs flex-shrink-0">
                    {driver.tireCount}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Detailed Breakdown */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Vehicle Breakdown */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Tires by Vehicle (Top 15)</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={analytics.byVehicle.slice(0, 15)} layout="horizontal">
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" />
                <YAxis dataKey="plateNumber" type="category" width={80} />
                <Tooltip />
                <Bar dataKey="quantity" fill="#82ca9d" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Driver Breakdown */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg"><LocalizedText>Tires by Driver (Top 15)</LocalizedText></CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={analytics.byDriver.slice(0, 15)} layout="horizontal">
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" />
                <YAxis dataKey="driverName" type="category" width={80} />
                <Tooltip />
                <Bar dataKey="quantity" fill="#ffc658" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
