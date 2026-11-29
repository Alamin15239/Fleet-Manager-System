'use client'
import { LocalizedText } from '@/components/localized-text'
import { useLanguage } from '@/contexts/language-context'

import { useState, useEffect, useRef } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Download, FileText, BarChart3, Filter, Search, Calendar, Truck, User, Settings } from 'lucide-react'
import { toast } from '@/lib/localized-toast'
import { formatCurrency } from '@/lib/currency'
import { apiGet } from '@/lib/api'
import { createMaintenancePdf, createMaintenanceWorkbook } from '@/lib/maintenance-report-export'
import { persistGeneratedReport } from '@/lib/generated-report-storage'
import { usePermissions } from '@/contexts/permissions-context'
import { PdfPreviewDialog } from '@/components/pdf-preview-dialog'

interface MaintenanceRecord {
  id: string
  jobNumber?: string
  truckId?: string
  serviceType: string
  description: string | null
  datePerformed: string
  partsCost: number
  laborCost: number
  totalCost: number
  status: string
  currentMileage?: number
  oilQuantityLiters?: number
  isOilChange?: boolean
  driverName?: string
  mechanicName?: string
  notes?: string
  truck?: {
    id: string
    make: string
    model: string
    year: number
    licensePlate: string
    currentMileage?: number
    driverName?: string
  }
  trailer?: {
    id: string
    number: string
    driverName?: string | null
  }
  mechanic?: {
    id: string
    name: string
    specialty?: string
  }
  maintenanceJob?: {
    id: string
    name: string
    category: string
  }
  createdBy?: {
    id: string
    name: string
    email: string
  }
}

interface ReportSummary {
  totalRecords: number
  totalCost: number
  totalPartsCost: number
  totalLaborCost: number
  averageCost: number
  completedCount: number
  openCount: number
  inProgressCount: number
  scheduledCount: number
  serviceTypeBreakdown: Record<string, number>
  statusBreakdown: Record<string, number>
  monthlyBreakdown: Record<string, { count: number; cost: number }>
  mechanicBreakdown: Record<string, { count: number; cost: number }>
  vehicleBreakdown: Record<string, { count: number; cost: number }>
}

interface Truck {
  id: string
  make: string
  model: string
  year: number
  licensePlate: string
}

interface Trailer { id: string; number: string; driverName?: string | null }

interface Mechanic {
  id: string
  name: string
  specialty?: string
}

const emptyReportSummary: ReportSummary = {
  totalRecords: 0,
  totalCost: 0,
  totalPartsCost: 0,
  totalLaborCost: 0,
  averageCost: 0,
  completedCount: 0,
  openCount: 0,
  inProgressCount: 0,
  scheduledCount: 0,
  serviceTypeBreakdown: {},
  statusBreakdown: {},
  monthlyBreakdown: {},
  mechanicBreakdown: {},
  vehicleBreakdown: {}
}

export default function ReportsPage() {
  const { t } = useLanguage()
  const { canAccess, loading: permissionsLoading } = usePermissions()
  const canViewReports = canAccess('reports')
  const maintenanceRequestId = useRef(0)
  const [maintenance, setMaintenance] = useState<MaintenanceRecord[]>([])
  const [summary, setSummary] = useState<ReportSummary>(emptyReportSummary)
  const [trucks, setTrucks] = useState<Truck[]>([])
  const [trailers, setTrailers] = useState<Trailer[]>([])
  const [mechanics, setMechanics] = useState<Mechanic[]>([])
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [format, setFormat] = useState<'pdf' | 'excel'>('pdf')
  const [selectedRecords, setSelectedRecords] = useState<string[]>([])
  const [selectionActive, setSelectionActive] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [serviceTypeFilter, setServiceTypeFilter] = useState('all')
  const [truckFilter, setTruckFilter] = useState<string[]>([])
  const [trailerFilter, setTrailerFilter] = useState<string[]>([])
  const [mechanicFilter, setMechanicFilter] = useState('all')
  const [truckSearch, setTruckSearch] = useState('')
  const [trailerSearch, setTrailerSearch] = useState('')
  const [reportError, setReportError] = useState<string | null>(null)
  const [pdfPreviewOpen, setPdfPreviewOpen] = useState(false)
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState<string | null>(null)
  const [pdfPreviewLoading, setPdfPreviewLoading] = useState(false)
  const [pdfPreviewError, setPdfPreviewError] = useState<string | null>(null)

  useEffect(() => () => { if (pdfPreviewUrl) URL.revokeObjectURL(pdfPreviewUrl) }, [pdfPreviewUrl])

  useEffect(() => {
    if (permissionsLoading || !canViewReports) return
    fetchTrucks()
    fetchTrailers()
    fetchMechanics()
  }, [permissionsLoading, canViewReports])

  useEffect(() => {
    if (permissionsLoading || !canViewReports) {
      if (!permissionsLoading) setLoading(false)
      return
    }
    const requestId = ++maintenanceRequestId.current
    const timer = window.setTimeout(() => { void fetchMaintenance(requestId) }, searchTerm ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      if (maintenanceRequestId.current === requestId) maintenanceRequestId.current += 1
    }
  }, [permissionsLoading, canViewReports, startDate, endDate, searchTerm, statusFilter, serviceTypeFilter, truckFilter, trailerFilter, mechanicFilter])

  const fetchMaintenance = async (requestId: number) => {
    try {
      const params = new URLSearchParams()
      if (startDate) params.append('startDate', startDate)
      if (endDate) params.append('endDate', endDate)
      if (searchTerm) params.append('search', searchTerm)
      if (statusFilter !== 'all') params.append('status', statusFilter)
      if (serviceTypeFilter !== 'all') params.append('serviceType', serviceTypeFilter)
      truckFilter.forEach(id => params.append('truckIds', id))
      trailerFilter.forEach(id => params.append('trailerIds', id))
      if (mechanicFilter !== 'all') params.append('mechanicId', mechanicFilter)

      const response = await apiGet(`/api/maintenance/reports?${params.toString()}`)
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) throw new Error(data.error || `Failed to load report data (${response.status})`)
      if (requestId !== maintenanceRequestId.current) return
      setMaintenance(Array.isArray(data.data) ? data.data : [])
      setSummary({ ...emptyReportSummary, ...(data.summary || {}) })
      setSelectedRecords([])
      setSelectionActive(false)
      setReportError(null)
    } catch (error) {
      console.error('Error fetching maintenance:', error)
      if (requestId === maintenanceRequestId.current) {
        setReportError(error instanceof Error ? error.message : 'Failed to fetch maintenance data')
        setMaintenance([])
        setSummary(emptyReportSummary)
        toast.error(error instanceof Error ? error.message : 'Failed to fetch maintenance data')
      }
    } finally {
      if (requestId === maintenanceRequestId.current) setLoading(false)
    }
  }

  const fetchTrucks = async () => {
    try {
      const response = await apiGet('/api/trucks?limit=1000')
      if (response.ok) {
        const data = await response.json()
        setTrucks(Array.isArray(data) ? data : data.data || data.trucks || [])
      }
    } catch (error) {
      console.error('Error fetching trucks:', error)
    }
  }

  const fetchMechanics = async () => {
    try {
      const response = await apiGet('/api/mechanics?limit=1000')
      if (response.ok) {
        const data = await response.json()
        setMechanics(Array.isArray(data) ? data : data.mechanics || data.data || [])
      }
    } catch (error) {
      console.error('Error fetching mechanics:', error)
    }
  }

  const fetchTrailers = async () => {
    try {
      const response = await apiGet('/api/trailers?limit=1000')
      if (response.ok) {
        const data = await response.json()
        setTrailers(data.data || [])
      }
    } catch (error) { console.error('Error fetching trailers:', error) }
  }

  const getVehicleDisplay = (record: MaintenanceRecord) => {
    if (record.truck) {
      return `${record.truck.licensePlate} - ${record.truck.year} ${record.truck.make} ${record.truck.model}`
    }
    if (record.trailer) {
      return `Trailer ${record.trailer.number}`
    }
    return 'N/A'
  }

  const getDriverName = (record: MaintenanceRecord) => {
    // First check if maintenance record has driverName stored
    if (record.driverName) {
      return record.driverName
    }
    // Fallback to vehicle data
    if (record.truck?.driverName) {
      return record.truck.driverName
    }
    if (record.trailer?.driverName) {
      return record.trailer.driverName
    }
    return 'N/A'
  }

  const getSearchedMaintenance = () => {
    return maintenance // Already filtered by API
  }

  const getFilteredMaintenance = () => {
    const searched = getSearchedMaintenance()
    
    if (selectionActive) {
      return searched.filter(record => selectedRecords.includes(record.id))
    }
    
    return searched
  }

  const toggleRecord = (recordId: string) => {
    const currentSelection = selectionActive ? selectedRecords : getSearchedMaintenance().map(record => record.id)
    setSelectionActive(true)
    setSelectedRecords(currentSelection.includes(recordId)
      ? currentSelection.filter(id => id !== recordId)
      : [...currentSelection, recordId])
  }

  const selectAll = () => {
    const searched = getSearchedMaintenance()
    setSelectedRecords(searched.map(r => r.id))
    setSelectionActive(true)
  }

  const selectSearched = () => {
    const searched = getSearchedMaintenance()
    const newSelected = [...selectedRecords, ...searched.map(r => r.id).filter(id => !selectedRecords.includes(id))]
    setSelectedRecords(newSelected)
    setSelectionActive(true)
  }

  const clearSelection = () => {
    setSelectedRecords([])
    setSelectionActive(true)
  }

  const generateReport = async () => {
    setGenerating(true)
    try {
      const filteredMaintenance = getFilteredMaintenance()
      
      if (format === 'pdf') {
        setPdfPreviewOpen(true)
        setPdfPreviewLoading(true)
        setPdfPreviewError(null)
        const blob = await createMaintenancePdf(filteredMaintenance, `${startDate || 'All time'} to ${endDate || 'Current'}`)
        const url = URL.createObjectURL(blob)
        setPdfPreviewUrl(url)
      } else {
        await exportMaintenanceExcel(filteredMaintenance)
      }
      
      toast.success('Report generated successfully')
    } catch (error) {
      if (format === 'pdf') setPdfPreviewError(error instanceof Error ? error.message : 'Failed to generate report')
      toast.error(error instanceof Error ? error.message : 'Failed to generate report')
    } finally {
      setGenerating(false)
      setPdfPreviewLoading(false)
    }
  }

  const downloadReport = async () => {
    setGenerating(true)
    try {
      const filteredMaintenance = getFilteredMaintenance()
      
      if (format === 'pdf') {
        const blob = await createMaintenancePdf(filteredMaintenance, `${startDate || 'All time'} to ${endDate || 'Current'}`)
        await downloadBlob(blob, `maintenance-report-${new Date().toISOString().slice(0, 10)}.pdf`)
      } else {
        await exportMaintenanceExcel(filteredMaintenance)
      }
      
      toast.success('Report downloaded successfully')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to download report')
    } finally {
      setGenerating(false)
    }
  }

  const downloadBlob = async (blob: Blob, filename: string) => {
    await persistGeneratedReport({ module: 'maintenance-report-downloads', fileName: filename, blob })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const exportMaintenanceExcel = async (data: MaintenanceRecord[]) => {
    const workbook = await createMaintenanceWorkbook(data)
    await downloadBlob(workbook, `maintenance-report-${new Date().toISOString().slice(0, 10)}.xlsx`)
  }

  useEffect(() => {
    const handleFleetDataChanged = () => {
      const requestId = ++maintenanceRequestId.current
      void fetchMaintenance(requestId)
      void fetchTrucks()
      void fetchMechanics()
      void fetchTrailers()
    }
    window.addEventListener('fleet:data-changed', handleFleetDataChanged)
    return () => window.removeEventListener('fleet:data-changed', handleFleetDataChanged)
  }, [])

  if (permissionsLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-32 w-32 border-b-2 border-gray-900" />
      </div>
    )
  }

  if (!canViewReports) {
    return <div className="container mx-auto p-6"><Card><CardContent className="p-6 text-muted-foreground"><LocalizedText>You do not have permission to view reports.</LocalizedText></CardContent></Card></div>
  }

  if (loading) {
    return (
      <div role="status" className="flex min-h-screen items-center justify-center gap-3 text-sm text-muted-foreground">
        <div aria-hidden="true" className="animate-spin rounded-full h-8 w-8 border-2 border-muted border-t-primary"></div>
        <LocalizedText>Loading...</LocalizedText>
      </div>
    )
  }

  const filteredMaintenance = getFilteredMaintenance()
  const visibleTrucks = trucks.filter(truck => `${truck.licensePlate} ${truck.make} ${truck.model}`.toLowerCase().includes(truckSearch.toLowerCase()))
  const visibleTrailers = trailers.filter(trailer => trailer.number.toLowerCase().includes(trailerSearch.toLowerCase()))
  const setVisibleVehicleSelection = (type: 'truck' | 'trailer', selected: boolean) => {
    if (type === 'truck') {
      const visibleIds = visibleTrucks.map(truck => truck.id)
      setTruckFilter(current => selected
        ? [...new Set([...current, ...visibleIds])]
        : current.filter(id => !visibleIds.includes(id)))
      return
    }
    const visibleIds = visibleTrailers.map(trailer => trailer.id)
    setTrailerFilter(current => selected
      ? [...new Set([...current, ...visibleIds])]
      : current.filter(id => !visibleIds.includes(id)))
  }

  return (
      <div className="container mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      {reportError && <Card className="border-destructive"><CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"><p className="text-sm text-destructive">{reportError}</p><Button size="sm" variant="outline" onClick={() => { setReportError(null); const requestId = ++maintenanceRequestId.current; void fetchMaintenance(requestId) }}>Retry</Button></CardContent></Card>}
      <section className="overflow-hidden rounded-2xl border bg-gradient-to-br from-slate-950 via-slate-900 to-emerald-950 text-white shadow-sm">
        <div className="flex flex-col gap-6 p-5 sm:p-7 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-4">
            <div className="flex items-center gap-3"><span className="rounded-xl bg-white/10 p-3"><FileText className="h-6 w-6"/></span><div><p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-300"><LocalizedText>Fleet insights</LocalizedText></p><h1 className="text-2xl font-bold tracking-tight sm:text-3xl"><LocalizedText>Maintenance Reports</LocalizedText></h1></div></div>
            <p className="max-w-2xl text-sm text-slate-300"><LocalizedText>Review truck and trailer maintenance history, workshop job cards, and fleet costs in one report.</LocalizedText></p>
            <div className="flex flex-wrap gap-2 text-xs"><Badge className="border-white/15 bg-white/10 text-white hover:bg-white/10">{trucks.length} trucks</Badge><Badge className="border-white/15 bg-white/10 text-white hover:bg-white/10">{trailers.length} trailers</Badge><Badge className="border-white/15 bg-white/10 text-white hover:bg-white/10">{filteredMaintenance.length} matching records</Badge><span className="self-center text-slate-300">{selectionActive ? `${selectedRecords.length} selected` : 'All matching records included'}</span></div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
          <Button className="bg-emerald-500 text-white hover:bg-emerald-600" onClick={generateReport} disabled={generating || filteredMaintenance.length === 0}>
            <FileText className="h-4 w-4 mr-2" />
            {generating ? 'Preparing...' : format === 'pdf' ? 'Preview PDF' : 'Generate Excel'}
          </Button>
          <Button onClick={downloadReport} disabled={generating || filteredMaintenance.length === 0} variant="outline">
            <Download className="h-4 w-4 mr-2" />
            {format === 'pdf' ? 'Download PDF' : 'Download Excel'}
          </Button>
          </div>
        </div>
      </section>

      <Tabs defaultValue="filters" className="space-y-6">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="filters" className="flex items-center gap-2">
            <Filter className="h-4 w-4" />
            Filters & Settings
          </TabsTrigger>
          <TabsTrigger value="summary" className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4" />
            Summary & Analytics
          </TabsTrigger>
          <TabsTrigger value="preview" className="flex items-center gap-2">
            <FileText className="h-4 w-4" />
            Data Preview
          </TabsTrigger>
        </TabsList>

        <TabsContent value="filters" className="space-y-6">
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Calendar className="h-5 w-5" />
                  Date Range
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label><LocalizedText>Start Date</LocalizedText></Label>
                  <Input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                  />
                </div>
                <div>
                  <Label><LocalizedText>End Date</LocalizedText></Label>
                  <Input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Settings className="h-5 w-5" />
                  Report Settings
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label><LocalizedText>Format</LocalizedText></Label>
                  <Select value={format} onValueChange={(value: 'pdf' | 'excel') => setFormat(value)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="pdf"><LocalizedText>PDF Report</LocalizedText></SelectItem>
                      <SelectItem value="excel"><LocalizedText>Excel Spreadsheet</LocalizedText></SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Select Records ({selectionActive ? selectedRecords.length : 'all'} selected)</Label>
                  <div className="flex gap-2 flex-wrap">
                    <Button variant="outline" size="sm" onClick={selectAll}>
                      <LocalizedText>Select All</LocalizedText>
                    </Button>
                    <Button variant="outline" size="sm" onClick={selectSearched}>
                      <LocalizedText>Select Filtered</LocalizedText>
                    </Button>
                    <Button variant="outline" size="sm" onClick={clearSelection}>
                      <LocalizedText>Clear</LocalizedText>
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Filter className="h-5 w-5" />
                Advanced Filters
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-2">
                  <Label><LocalizedText>Search</LocalizedText></Label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                    <Input
                      placeholder="Search records..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="pl-10"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label><LocalizedText>Status</LocalizedText></Label>
                  <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all"><LocalizedText>All Status</LocalizedText></SelectItem>
                      <SelectItem value="OPEN"><LocalizedText>Open</LocalizedText></SelectItem>
                      <SelectItem value="COMPLETED"><LocalizedText>Completed</LocalizedText></SelectItem>
                      <SelectItem value="IN_PROGRESS"><LocalizedText>In Progress</LocalizedText></SelectItem>
                      <SelectItem value="SCHEDULED"><LocalizedText>Scheduled</LocalizedText></SelectItem>
                      <SelectItem value="CANCELLED"><LocalizedText>Cancelled</LocalizedText></SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label><LocalizedText>Service Type</LocalizedText></Label>
                  <Select value={serviceTypeFilter} onValueChange={setServiceTypeFilter}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all"><LocalizedText>All Services</LocalizedText></SelectItem>
                      <SelectItem value="oil"><LocalizedText>Oil Changes</LocalizedText></SelectItem>
                      <SelectItem value="brake"><LocalizedText>Brake Service</LocalizedText></SelectItem>
                      <SelectItem value="tire"><LocalizedText>Tire Service</LocalizedText></SelectItem>
                      <SelectItem value="engine"><LocalizedText>Engine Service</LocalizedText></SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label><LocalizedText>Trucks (select any number)</LocalizedText></Label>
                  <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-2">
                    <Input aria-label="Search trucks" placeholder="Search trucks…" value={truckSearch} onChange={event => setTruckSearch(event.target.value)} className="h-8"/>
                    <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" onClick={() => setVisibleVehicleSelection('truck', true)}>Select shown</Button><Button type="button" size="sm" variant="ghost" onClick={() => setTruckFilter([])}>Clear</Button><span className="ml-auto self-center text-xs text-muted-foreground">{truckFilter.length}/{trucks.length}</span></div>
                    {visibleTrucks.map(truck => <label key={truck.id} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={truckFilter.includes(truck.id)} onCheckedChange={checked => setTruckFilter(prev => checked ? [...prev, truck.id] : prev.filter(id => id !== truck.id))} />
                      <span>{truck.licensePlate} - {truck.year} {truck.make} {truck.model}</span>
                    </label>)}
                    {visibleTrucks.length === 0 && <p className="py-2 text-center text-xs text-muted-foreground"><LocalizedText>No trucks match that search.</LocalizedText></p>}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label><LocalizedText>Trailers (select any number)</LocalizedText></Label>
                  <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border p-2">
                    <Input aria-label="Search trailers" placeholder="Search trailer number…" value={trailerSearch} onChange={event => setTrailerSearch(event.target.value)} className="h-8"/>
                    <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" onClick={() => setVisibleVehicleSelection('trailer', true)}>Select shown</Button><Button type="button" size="sm" variant="ghost" onClick={() => setTrailerFilter([])}>Clear</Button><span className="ml-auto self-center text-xs text-muted-foreground">{trailerFilter.length}/{trailers.length}</span></div>
                    {visibleTrailers.map(trailer => <label key={trailer.id} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={trailerFilter.includes(trailer.id)} onCheckedChange={checked => setTrailerFilter(prev => checked ? [...prev, trailer.id] : prev.filter(id => id !== trailer.id))} />
                      <span>Trailer {trailer.number}</span>
                    </label>)}
                    {visibleTrailers.length === 0 && <p className="py-2 text-center text-xs text-muted-foreground"><LocalizedText>No trailers match that search.</LocalizedText></p>}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label><LocalizedText>Mechanic</LocalizedText></Label>
                  <Select value={mechanicFilter} onValueChange={setMechanicFilter}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all"><LocalizedText>All Mechanics</LocalizedText></SelectItem>
                      {mechanics.map((mechanic) => (
                        <SelectItem key={mechanic.id} value={mechanic.id}>
                          {mechanic.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="summary" className="space-y-6">
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium"><LocalizedText>Total Records</LocalizedText></CardTitle>
                <FileText className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{summary.totalRecords}</div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium"><LocalizedText>Open Job Cards</LocalizedText></CardTitle>
                <FileText className="h-4 w-4 text-amber-600" />
              </CardHeader>
              <CardContent><div className="text-2xl font-bold">{summary.openCount}</div></CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium"><LocalizedText>Total Cost</LocalizedText></CardTitle>
                <BarChart3 className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCurrency(summary.totalCost)}</div>
                <p className="text-xs text-muted-foreground">
                  Parts: {formatCurrency(summary.totalPartsCost)} | Labor: {formatCurrency(summary.totalLaborCost)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground"><LocalizedText>Includes maintenance history and recorded job card costs.</LocalizedText></p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium"><LocalizedText>Average Cost</LocalizedText></CardTitle>
                <BarChart3 className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{formatCurrency(summary.averageCost)}</div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium"><LocalizedText>Completed</LocalizedText></CardTitle>
                <Calendar className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-green-600">{summary.completedCount}</div>
                <p className="text-xs text-muted-foreground">
                  In Progress: {summary.inProgressCount} | Scheduled: {summary.scheduledCount}
                </p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle><LocalizedText>Service Type Breakdown</LocalizedText></CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {Object.entries(summary.serviceTypeBreakdown)
                    .sort(([,a], [,b]) => b - a)
                    .slice(0, 8)
                    .map(([type, count]) => (
                    <div key={type} className="flex justify-between items-center">
                      <span className="text-sm font-medium">{type}</span>
                      <Badge variant="secondary">{count} records</Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle><LocalizedText>Top Mechanics</LocalizedText></CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {Object.entries(summary.mechanicBreakdown)
                    .sort(([,a], [,b]) => b.count - a.count)
                    .slice(0, 8)
                    .map(([mechanic, stats]) => (
                    <div key={mechanic} className="flex justify-between items-center">
                      <div>
                        <span className="text-sm font-medium">{mechanic}</span>
                        <p className="text-xs text-muted-foreground">{formatCurrency(stats.cost)} total</p>
                      </div>
                      <Badge variant="outline">{stats.count} jobs</Badge>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="preview">
          <Card>
            <CardHeader>
              <CardTitle><LocalizedText>Maintenance Records Preview</LocalizedText></CardTitle>
              <CardDescription>
                {filteredMaintenance.length} records found
                {selectionActive && ` (${selectedRecords.length} selected for report)`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {maintenance.length === 0 ? <div className="rounded-xl border border-dashed bg-muted/20 px-5 py-12 text-center"><div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted"><FileText className="h-6 w-6 text-muted-foreground"/></div><h3 className="font-semibold"><LocalizedText>No matching maintenance activity</LocalizedText></h3><p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground"><LocalizedText>Reports include maintenance entries and workshop job cards for your trucks and trailers. Clear date, vehicle, status, or search filters to see more records.</LocalizedText></p><Button className="mt-4" variant="outline" onClick={() => { setStartDate(''); setEndDate(''); setSearchTerm(''); setStatusFilter('all'); setServiceTypeFilter('all'); setTruckFilter([]); setTrailerFilter([]); setMechanicFilter('all') }}>Reset filters</Button></div> :
              <div className="max-h-[65vh] overflow-auto">
                <table className="w-full min-w-[920px] border-collapse border border-gray-300">
                  <thead>
                    <tr className="bg-gray-100">
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Select</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Record</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Date</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Vehicle</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Driver</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Service</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Mechanic</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Cost</LocalizedText></th>
                      <th className="border border-gray-300 p-2 text-left"><LocalizedText>Status</LocalizedText></th>
                    </tr>
                  </thead>
                  <tbody>
                    {getSearchedMaintenance().map((record) => {
                      const isSelected = selectedRecords.includes(record.id)
                      return (
                        <tr key={record.id} className={isSelected ? 'bg-blue-50' : ''}>
                          <td className="border border-gray-300 p-2">
                            <Checkbox
                              checked={selectionActive ? isSelected : true}
                              onCheckedChange={() => toggleRecord(record.id)}
                            />
                          </td>
                          <td className="border border-gray-300 p-2">{record.jobNumber ? <div><Badge variant="outline"><LocalizedText>Workshop Job Card</LocalizedText></Badge><p className="mt-1 text-xs text-muted-foreground">{record.jobNumber}</p></div> : <Badge variant="secondary"><LocalizedText>Maintenance</LocalizedText></Badge>}</td>
                          <td className="border border-gray-300 p-2">
                            {new Date(record.datePerformed).toLocaleDateString()}
                          </td>
                          <td className="border border-gray-300 p-2">
                            {getVehicleDisplay(record)}
                          </td>
                          <td className="border border-gray-300 p-2">{getDriverName(record)}</td>
                          <td className="border border-gray-300 p-2">
                            <div>
                              <div className="font-medium">{record.serviceType}</div>
                              {record.description && (
                                <div className="text-xs text-gray-500 truncate max-w-32">
                                  {record.description}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="border border-gray-300 p-2">
                            {record.mechanic?.name || record.mechanicName || 'N/A'}
                          </td>
                          <td className="border border-gray-300 p-2 font-medium">
                            {formatCurrency(record.totalCost)}
                          </td>
                          <td className="border border-gray-300 p-2">
                            <Badge 
                              variant={record.status === 'COMPLETED' ? 'default' : 
                                      record.status === 'IN_PROGRESS' ? 'secondary' : 'outline'}
                            >
                              {record.status}
                            </Badge>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <p className="text-sm text-gray-500 mt-2">
                  Showing all {getSearchedMaintenance().length} records
                  {searchTerm && ` (filtered from ${maintenance.length} total)`}
                </p>
              </div>}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <PdfPreviewDialog
        open={pdfPreviewOpen}
        onOpenChange={setPdfPreviewOpen}
        title="Maintenance report"
        url={pdfPreviewUrl}
        loading={pdfPreviewLoading}
        error={pdfPreviewError}
        downloadName={`maintenance-report-${new Date().toISOString().slice(0, 10)}.pdf`}
        onDownload={async () => {
          if (!pdfPreviewUrl) throw new Error('No maintenance report is ready')
          const response = await fetch(pdfPreviewUrl)
          if (!response.ok) throw new Error('Could not read the maintenance report preview')
          const blob = await response.blob()
          const fileName = `maintenance-report-${new Date().toISOString().slice(0, 10)}.pdf`
          await persistGeneratedReport({ module: 'maintenance-report-downloads', fileName, blob })
        }}
      />
    </div>
  )
}
