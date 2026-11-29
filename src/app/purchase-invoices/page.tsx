'use client'

import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { LocalizedText } from '@/components/localized-text'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { usePermissions } from '@/contexts/permissions-context'
import { useLanguage } from '@/contexts/language-context'
import { apiGet, apiPatch, apiPost } from '@/lib/api'
import { formatCurrency } from '@/lib/currency'
import { toast } from '@/lib/localized-toast'
import { Activity, ArrowLeft, BadgeCheck, BookOpen, Building2, Calculator, CalendarDays, CheckCheck, Copy, Download, FileBarChart, FilePlus2, FileText, Filter, Loader2, Plus, Printer, Receipt, Search, ShieldCheck, Truck, Undo2, X } from 'lucide-react'
import { combinePurchaseInvoiceDocuments, renderPurchaseInvoiceDocument, type PurchaseInvoiceCompany, type PurchaseInvoiceDocumentData } from '@/lib/purchase-invoice-document'
import { downloadPurchaseInvoicePdf } from '@/lib/purchase-invoice-pdf'
import { buildPurchaseInvoiceReportEntries, renderPurchaseInvoiceReportDocument, type PurchaseInvoiceReportCompany } from '@/lib/purchase-invoice-report'
import { usePurchaseInvoicePdfUrl } from '@/hooks/use-purchase-invoice-pdf-url'
import { FileUpload } from '@/components/file-upload'
import { createPurchaseInvoiceReportQrDataUrl } from '@/lib/purchase-invoice-report-qr'
import { persistGeneratedPdf } from '@/lib/generated-pdf-storage'
import { persistGeneratedReport } from '@/lib/generated-report-storage'

type Category = 'MAINTENANCE' | 'SPARE_PARTS' | 'TIRE' | 'BATTERY' | 'OIL_FILTER' | 'OTHER'
type AssetType = 'TRUCK' | 'TRAILER'
type Tab = 'invoices' | 'reports' | 'vehicle-accounts' | 'vendor-accounts' | 'vat'

interface Vendor {
  id: string
  name: string
  vatRegistration?: string | null
  phone?: string | null
  email?: string | null
  address?: string | null
  isActive: boolean
}

interface TruckOption {
  id: string
  licensePlate: string
  make: string
  model: string
  year: number
}

interface TrailerOption { id: string; number: string }

interface InventoryItemOption { id: string; name: string; partNumber?: string | null; category: string; unit: string; oilGrade?: string | null }

interface DraftLine {
  key: string
  category: Category
  description: string
  quantity: string
  unitPrice: string
  assetType: AssetType
  assetId: string
  inventoryItemId: string
}

interface InvoiceLine {
  id: string
  lineNumber: number
  category: Category
  description: string
  quantity: number
  unitPrice: number
  netAmount: number
  vatAmount: number
  totalAmount: number
  truck?: TruckOption | null
  trailer?: TrailerOption | null
}

interface PurchaseInvoice {
  id: string
  internalNumber: string
  vendorInvoiceNumber?: string | null
  invoiceDate: string
  dueDate?: string | null
  isVatInvoice: boolean
  pricesIncludeVat: boolean
  vatRate: number
  subtotal: number
  vatTotal: number
  grandTotal: number
  status: 'POSTED' | 'VOID'
  notes?: string | null
  vendor: Vendor
  lines: InvoiceLine[]
}

interface PurchaseInvoiceReportMatch {
  invoice: PurchaseInvoice
  lines: InvoiceLine[]
  payable: number
}

interface AccountRow {
  id: string | null
  assetType?: AssetType
  assetId?: string
  vendorId?: string
  label: string
  code: string
  balance: number
  active?: boolean
}

interface LedgerLine {
  id: string
  date: string
  invoiceId: string
  invoiceNumber: string
  vendor: string
  vendorInvoiceNumber?: string | null
  category?: Category | null
  description: string
  debit: number
  credit: number
}

const blankLine = (): DraftLine => ({
  key: `line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  category: 'MAINTENANCE',
  description: '',
  quantity: '1',
  unitPrice: '',
  assetType: 'TRUCK',
  assetId: '',
  inventoryItemId: '',
})

const categoryLabels: Record<Category, string> = {
  MAINTENANCE: 'Maintenance',
  SPARE_PARTS: 'Spare parts',
  TIRE: 'Tire',
  BATTERY: 'Battery',
  OIL_FILTER: 'Oil & filter',
  OTHER: 'Other expense',
}

const emptySummary = { invoiceCount: 0, subtotal: 0, vatTotal: 0, payableTotal: 0 }

function moneyCents(amount: number) { return Math.round((amount + Number.EPSILON) * 100) }

export default function PurchaseInvoicesPage() {
  const { canAccess, canCreate, canUpdate, canDelete, loading: permissionsLoading } = usePermissions()
  const { t } = useLanguage()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dataError, setDataError] = useState('')
  const [invoices, setInvoices] = useState<PurchaseInvoice[]>([])
  const [company, setCompany] = useState<PurchaseInvoiceReportCompany | null>(null)
  const [vendors, setVendors] = useState<Vendor[]>([])
  const [trucks, setTrucks] = useState<TruckOption[]>([])
  const [trailers, setTrailers] = useState<TrailerOption[]>([])
  const [inventoryItems, setInventoryItems] = useState<InventoryItemOption[]>([])
  const [vehicleAccounts, setVehicleAccounts] = useState<AccountRow[]>([])
  const [vendorAccounts, setVendorAccounts] = useState<AccountRow[]>([])
  const [inputVatBalance, setInputVatBalance] = useState(0)
  const [summary, setSummary] = useState(emptySummary)
  const [tab, setTab] = useState<Tab>('invoices')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [invoiceDateFrom, setInvoiceDateFrom] = useState('')
  const [invoiceDateTo, setInvoiceDateTo] = useState('')
  const [invoiceAmountMin, setInvoiceAmountMin] = useState('')
  const [invoiceAmountMax, setInvoiceAmountMax] = useState('')
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([])
  const [batchDialogOpen, setBatchDialogOpen] = useState(false)
  const [batchDocumentHtml, setBatchDocumentHtml] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
  const batchPreviewRef = useRef<HTMLIFrameElement>(null)
  const [reportSearch, setReportSearch] = useState('')
  const [reportAssetSearch, setReportAssetSearch] = useState('')
  const [reportAssetIds, setReportAssetIds] = useState<string[]>([])
  const [reportDateFrom, setReportDateFrom] = useState('')
  const [reportDateTo, setReportDateTo] = useState('')
  const [reportAmountMin, setReportAmountMin] = useState('')
  const [reportAmountMax, setReportAmountMax] = useState('')
  const [reportStatusFilter, setReportStatusFilter] = useState<'POSTED' | 'VOID' | 'ALL'>('POSTED')
  const [reportInvoices, setReportInvoices] = useState<PurchaseInvoiceReportMatch[]>([])
  const [reportLoading, setReportLoading] = useState(false)
  const [reportError, setReportError] = useState('')
  const [reportDialogOpen, setReportDialogOpen] = useState(false)
  const [reportDocumentHtml, setReportDocumentHtml] = useState('')
  const [reportShareUrl, setReportShareUrl] = useState('')
  const [reportBusy, setReportBusy] = useState(false)
  const reportPreviewRef = useRef<HTMLIFrameElement>(null)
  const [entryMode, setEntryMode] = useState<'invoice' | 'vendor' | null>(null)
  const [vendorReturnsToInvoice, setVendorReturnsToInvoice] = useState(false)
  const [selectedInvoice, setSelectedInvoice] = useState<PurchaseInvoice | null>(null)
  const [invoiceDocumentHtml, setInvoiceDocumentHtml] = useState('')
  const [invoiceShareUrl, setInvoiceShareUrl] = useState('')
  const invoicePreviewRef = useRef<HTMLIFrameElement>(null)
  const [ledgerSelection, setLedgerSelection] = useState<{ type: 'TRUCK' | 'TRAILER' | 'VENDOR' | 'VAT'; id: string; label: string; code: string; balance: number } | null>(null)
  const [ledgerLines, setLedgerLines] = useState<LedgerLine[]>([])
  const [ledgerLoading, setLedgerLoading] = useState(false)
  const [activeAssetLine, setActiveAssetLine] = useState<string | null>(null)
  const [vendorSearch, setVendorSearch] = useState('')
  const [vendorPickerOpen, setVendorPickerOpen] = useState(false)
  const [assetSearch, setAssetSearch] = useState<Record<string, string>>({})
  const [vendorForm, setVendorForm] = useState({ name: '', vatRegistration: '', phone: '', email: '', address: '' })
  const [invoiceForm, setInvoiceForm] = useState({
    vendorId: '', vendorInvoiceNumber: '', invoiceDate: new Date().toISOString().slice(0, 10), dueDate: '',
    isVatInvoice: true, pricesIncludeVat: false, vatRate: '15', notes: '', lines: [blankLine()],
  })
  const invoicePdf = usePurchaseInvoicePdfUrl(invoiceDocumentHtml, {}, selectedInvoice ? {
    entityId: selectedInvoice.id,
    fileName: `${selectedInvoice.internalNumber}.pdf`,
  } : undefined)
  const batchPdf = usePurchaseInvoicePdfUrl(batchDocumentHtml)
  const reportPdf = usePurchaseInvoicePdfUrl(reportDocumentHtml)
  const canRead = canAccess('purchase-invoices')
  const canWrite = canCreate('purchase-invoices')
  const canReverse = canUpdate('purchase-invoices')

  const updateEntryUrl = (mode: 'invoice' | 'vendor' | null, returnToInvoice = false, replace = false) => {
    const url = new URL(window.location.href)
    if (mode) {
      url.searchParams.set('entry', mode)
      if (returnToInvoice) url.searchParams.set('returnTo', 'invoice')
      else url.searchParams.delete('returnTo')
    } else {
      url.searchParams.delete('entry')
      url.searchParams.delete('returnTo')
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`
    if (replace) window.history.replaceState(window.history.state, '', nextUrl)
    else window.history.pushState({ ...(window.history.state || {}), purchaseInvoiceEntry: true }, '', nextUrl)
    setEntryMode(mode)
    setVendorReturnsToInvoice(returnToInvoice)
  }

  const openInvoiceEntry = () => updateEntryUrl('invoice')
  const openVendorEntry = (returnToInvoice = false) => updateEntryUrl('vendor', returnToInvoice)
  const closeEntry = () => {
    if (window.history.state?.purchaseInvoiceEntry) {
      window.history.back()
      return
    }
    updateEntryUrl(null, false, true)
  }

  useEffect(() => {
    const syncEntryFromUrl = () => {
      const params = new URLSearchParams(window.location.search)
      const mode = params.get('entry')
      setEntryMode(mode === 'invoice' || mode === 'vendor' ? mode : null)
      setVendorReturnsToInvoice(params.get('returnTo') === 'invoice')
    }
    syncEntryFromUrl()
    window.addEventListener('popstate', syncEntryFromUrl)
    return () => window.removeEventListener('popstate', syncEntryFromUrl)
  }, [])

  const loadData = async () => {
    setDataError('')
    try {
      const response = await apiGet('/api/purchase-invoices')
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || 'Could not load purchase accounts')
      setInvoices(payload.invoices || [])
      setCompany(payload.company || null)
      setVendors(payload.vendors || [])
      setTrucks(payload.trucks || [])
      setTrailers(payload.trailers || [])
      setInventoryItems(payload.inventoryItems || [])
      setVehicleAccounts(payload.vehicleAccounts || [])
      setVendorAccounts(payload.vendorAccounts || [])
      setInputVatBalance(payload.inputVatBalance || 0)
      setSummary(payload.summary || emptySummary)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load invoices'
      setDataError(message)
      toast.error(message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadData() }, [])

  useEffect(() => {
    if (!selectedInvoice) {
      setInvoiceDocumentHtml('')
      setInvoiceShareUrl('')
      return
    }
    let cancelled = false
    const prepareInvoicePreview = async () => {
      setInvoiceDocumentHtml('')
      try {
        const response = await apiGet(`/api/purchase-invoices/${encodeURIComponent(selectedInvoice.id)}/share-link`)
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error || 'Unable to prepare invoice preview')
        const { default: QRCode } = await import('qrcode')
        const qrDataUrl = await QRCode.toDataURL(payload.shareUrl, { errorCorrectionLevel: 'H', margin: 1, width: 512 })
        if (cancelled) return
        setInvoiceShareUrl(payload.shareUrl)
        setInvoiceDocumentHtml(renderPurchaseInvoiceDocument(selectedInvoice as PurchaseInvoiceDocumentData, payload.company as PurchaseInvoiceCompany | null, payload.shareUrl, qrDataUrl))
      } catch (error) {
        if (!cancelled) toast.error(error instanceof Error ? error.message : 'Unable to prepare invoice preview')
      }
    }
    void prepareInvoicePreview()
    return () => { cancelled = true }
  }, [selectedInvoice])

  useEffect(() => {
    if (!ledgerSelection) {
      setLedgerLines([])
      return
    }
    let cancelled = false
    const loadLedger = async () => {
      setLedgerLoading(true)
      try {
        const response = await apiGet(`/api/purchase-invoices/ledger?type=${ledgerSelection.type}&id=${encodeURIComponent(ledgerSelection.id)}`)
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error || 'Could not load account activity')
        if (!cancelled) setLedgerLines(payload.lines || [])
      } catch (error) {
        if (!cancelled) toast.error(error instanceof Error ? error.message : 'Could not load account activity')
      } finally {
        if (!cancelled) setLedgerLoading(false)
      }
    }
    void loadLedger()
    return () => { cancelled = true }
  }, [ledgerSelection])

  const assetOptions = useMemo(() => [
    ...trucks.map((truck) => ({ type: 'TRUCK' as const, id: truck.id, key: `TRUCK:${truck.id}`, label: `${truck.licensePlate} · ${truck.make} ${truck.model} (${truck.year})` })),
    ...trailers.map((trailer) => ({ type: 'TRAILER' as const, id: trailer.id, key: `TRAILER:${trailer.id}`, label: `Trailer ${trailer.number}` })),
  ], [trucks, trailers])

  const matchingReportAssets = useMemo(() => {
    const query = reportAssetSearch.trim().toLowerCase()
    return assetOptions.filter((asset) => !query || asset.label.toLowerCase().includes(query))
  }, [assetOptions, reportAssetSearch])

  useEffect(() => {
    if (!reportAssetIds.length) {
      setReportInvoices([])
      setReportError('')
      setReportShareUrl('')
      setReportLoading(false)
      return
    }
    setReportLoading(true)
    setReportInvoices([])
    setReportShareUrl('')
    let cancelled = false
    const timer = window.setTimeout(async () => {
      setReportLoading(true)
      setReportError('')
      try {
        const response = await apiPost('/api/purchase-invoices/report', {
          assetKeys: reportAssetIds,
          search: reportSearch,
          dateFrom: reportDateFrom,
          dateTo: reportDateTo,
          amountMin: reportAmountMin,
          amountMax: reportAmountMax,
          status: reportStatusFilter,
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error || 'Could not load matching invoices')
        if (!cancelled) {
          setReportInvoices(payload.invoices || [])
          setCompany(payload.company || null)
          setReportShareUrl(payload.shareUrl || '')
        }
      } catch (error) {
        if (!cancelled) {
          setReportInvoices([])
          setReportError(error instanceof Error ? error.message : 'Could not load matching invoices')
        }
      } finally {
        if (!cancelled) setReportLoading(false)
      }
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [reportAssetIds, reportSearch, reportDateFrom, reportDateTo, reportAmountMin, reportAmountMax, reportStatusFilter])

  const reportTotals = useMemo(() => reportInvoices.reduce((totals, row) => {
    if (row.invoice.status !== 'POSTED') return totals
    return row.lines.reduce((current, line) => ({
      expense: current.expense + line.netAmount,
      vat: current.vat + line.vatAmount,
      payable: current.payable + line.totalAmount,
    }), totals)
  }, { expense: 0, vat: 0, payable: 0 }), [reportInvoices])

  const lineTotals = (line: DraftLine) => {
    const quantity = Number(line.quantity) || 0
    const unitPrice = Number(line.unitPrice) || 0
    const enteredCents = moneyCents(quantity * unitPrice)
    const rate = invoiceForm.isVatInvoice ? Number(invoiceForm.vatRate) || 0 : 0
    const net = invoiceForm.isVatInvoice && invoiceForm.pricesIncludeVat ? Math.round(enteredCents / (1 + rate / 100)) : enteredCents
    const vat = !invoiceForm.isVatInvoice ? 0 : invoiceForm.pricesIncludeVat ? enteredCents - net : Math.round(net * rate / 100)
    return { net: net / 100, vat: vat / 100, total: (net + vat) / 100 }
  }

  const draftTotals = useMemo(() => invoiceForm.lines.reduce((totals, line) => {
    const amounts = lineTotals(line)
    return { net: totals.net + amounts.net, vat: totals.vat + amounts.vat, total: totals.total + amounts.total }
  }, { net: 0, vat: 0, total: 0 }), [invoiceForm.lines, invoiceForm.isVatInvoice, invoiceForm.pricesIncludeVat, invoiceForm.vatRate])

  const hasInvoiceCriteria = Boolean(search.trim() || invoiceDateFrom || invoiceDateTo || invoiceAmountMin || invoiceAmountMax || statusFilter !== 'ALL')
  const filteredInvoices = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (!hasInvoiceCriteria) return []
    return invoices.filter((invoice) => {
      const matchesStatus = statusFilter === 'ALL' || invoice.status === statusFilter
      const matchesSearch = [invoice.internalNumber, invoice.vendorInvoiceNumber, invoice.vendor.name,
        ...invoice.lines.flatMap((line) => [line.description, line.truck?.licensePlate, line.trailer?.number])]
        .filter(Boolean).some((value) => String(value).toLowerCase().includes(needle)) || !needle
      const invoiceDate = new Date(invoice.invoiceDate).toISOString().slice(0, 10)
      const matchesDateFrom = !invoiceDateFrom || invoiceDate >= invoiceDateFrom
      const matchesDateTo = !invoiceDateTo || invoiceDate <= invoiceDateTo
      const minimum = invoiceAmountMin === '' ? null : Number(invoiceAmountMin)
      const maximum = invoiceAmountMax === '' ? null : Number(invoiceAmountMax)
      const matchesAmountMin = minimum === null || invoice.grandTotal >= minimum
      const matchesAmountMax = maximum === null || invoice.grandTotal <= maximum
      return matchesStatus && matchesSearch && matchesDateFrom && matchesDateTo && matchesAmountMin && matchesAmountMax
    })
  }, [invoices, search, statusFilter, hasInvoiceCriteria, invoiceDateFrom, invoiceDateTo, invoiceAmountMin, invoiceAmountMax])

  useEffect(() => {
    const visibleIds = new Set(filteredInvoices.map((invoice) => invoice.id))
    setSelectedInvoiceIds((current) => current.filter((id) => visibleIds.has(id)))
  }, [filteredInvoices])

  const allFilteredInvoicesSelected = filteredInvoices.length > 0 && filteredInvoices.every((invoice) => selectedInvoiceIds.includes(invoice.id))

  const filteredVehicleAccounts = useMemo(() => vehicleAccounts.filter((account) => account.label.toLowerCase().includes(search.toLowerCase())), [vehicleAccounts, search])
  const filteredVendorAccounts = useMemo(() => vendorAccounts.filter((account) => account.label.toLowerCase().includes(search.toLowerCase())), [vendorAccounts, search])

  const patchLine = (key: string, values: Partial<DraftLine>) => setInvoiceForm((current) => ({
    ...current,
    lines: current.lines.map((line) => line.key === key ? { ...line, ...values } : line),
  }))

  const submitVendor = async (event: FormEvent) => {
    event.preventDefault()
    setSaving(true)
    try {
      const response = await apiPost('/api/purchase-invoices/vendors', vendorForm)
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || 'Could not create vendor')
      toast.success('Vendor account created')
      setVendorForm({ name: '', vatRegistration: '', phone: '', email: '', address: '' })
      await loadData()
      setInvoiceForm((current) => ({ ...current, vendorId: payload.vendor.id }))
      setVendorSearch(payload.vendor.name)
      if (vendorReturnsToInvoice) updateEntryUrl('invoice', false, true)
      else closeEntry()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create vendor')
    } finally {
      setSaving(false)
    }
  }

  const submitInvoice = async (event: FormEvent) => {
    event.preventDefault()
    if (!invoiceForm.vendorId) return toast.error('Select a vendor before posting')
    if (invoiceForm.lines.some((line) => !line.assetId)) return toast.error('Assign every invoice line to a truck or trailer')
    setSaving(true)
    try {
      const response = await apiPost('/api/purchase-invoices', {
        ...invoiceForm,
        vatRate: Number(invoiceForm.vatRate) || 0,
        lines: invoiceForm.lines.map(({ key, ...line }) => line),
      })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || 'Could not post purchase invoice')
      toast.success(`Invoice ${payload.invoice.internalNumber} posted to the vehicle, VAT, and vendor accounts`)
      closeEntry()
      setSearch('')
      setInvoiceForm({ vendorId: '', vendorInvoiceNumber: '', invoiceDate: new Date().toISOString().slice(0, 10), dueDate: '', isVatInvoice: true, pricesIncludeVat: false, vatRate: '15', notes: '', lines: [blankLine()] })
      setVendorSearch('')
      setAssetSearch({})
      await loadData()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not post purchase invoice')
    } finally {
      setSaving(false)
    }
  }

  const reverseInvoice = async (invoice: PurchaseInvoice) => {
    if (!window.confirm(`Reverse ${invoice.internalNumber}? The app will create a matching opposite journal entry and retain the invoice for audit.`)) return
    setSaving(true)
    try {
      const response = await apiPatch('/api/purchase-invoices', { action: 'void', invoiceId: invoice.id })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || 'Could not reverse invoice')
      toast.success('Invoice reversed; its journal history was retained')
      setSelectedInvoice(null)
      await loadData()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not reverse invoice')
    } finally {
      setSaving(false)
    }
  }

  const openAccount = (account: AccountRow, type: 'TRUCK' | 'TRAILER' | 'VENDOR') => {
    const id = type === 'VENDOR' ? account.vendorId : account.assetId
    if (!id) return
    setLedgerSelection({ type, id, label: account.label, code: account.code, balance: account.balance })
  }

  const downloadSelectedInvoice = async () => {
    if (!selectedInvoice || !invoiceDocumentHtml) return
    setSaving(true)
    try {
      const fileName = `${selectedInvoice.internalNumber}.pdf`
      await downloadPurchaseInvoicePdf(invoiceDocumentHtml, fileName, {}, blob => persistGeneratedPdf({ type: 'purchase-invoice', entityId: selectedInvoice.id, fileName, blob }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to download invoice PDF')
    } finally {
      setSaving(false)
    }
  }

  const printSelectedInvoice = () => {
    const printWindow = invoicePreviewRef.current?.contentWindow
    if (!printWindow || !invoiceDocumentHtml) return
    printWindow.focus()
    printWindow.print()
  }

  const copyInvoiceShareLink = async () => {
    if (!invoiceShareUrl) return
    try {
      await navigator.clipboard.writeText(invoiceShareUrl)
      toast.success('Public invoice link copied')
    } catch {
      window.prompt('Copy this invoice link', invoiceShareUrl)
    }
  }

  const copyReportShareLink = async () => {
    if (!reportShareUrl) return
    try {
      await navigator.clipboard.writeText(reportShareUrl)
      toast.success('Public vehicle report link copied')
    } catch {
      window.prompt('Copy this vehicle report link', reportShareUrl)
    }
  }

  const resetInvoiceFilters = () => {
    setSearch('')
    setStatusFilter('ALL')
    setInvoiceDateFrom('')
    setInvoiceDateTo('')
    setInvoiceAmountMin('')
    setInvoiceAmountMax('')
    setSelectedInvoiceIds([])
  }

  const toggleInvoiceSelection = (invoiceId: string) => {
    setSelectedInvoiceIds((current) => {
      if (current.includes(invoiceId)) return current.filter((id) => id !== invoiceId)
      if (current.length >= 50) {
        toast.error('Select up to 50 invoices at a time. Refine your filters to make a smaller batch.')
        return current
      }
      return [...current, invoiceId]
    })
  }

  const toggleAllFilteredInvoices = () => {
    if (allFilteredInvoicesSelected) {
      setSelectedInvoiceIds((current) => current.filter((id) => !filteredInvoices.some((invoice) => invoice.id === id)))
      return
    }
    if (filteredInvoices.length > 50) {
      toast.error('More than 50 invoices match. Refine your filters to select a smaller batch.')
      return
    }
    setSelectedInvoiceIds(filteredInvoices.map((invoice) => invoice.id))
  }

  const buildBatchDocument = async () => {
    const selected = filteredInvoices.filter((invoice) => selectedInvoiceIds.includes(invoice.id))
    if (!selected.length) throw new Error('Select invoices before opening the batch preview')
    if (selected.length > 50) throw new Error('Select up to 50 invoices at a time')
    const response = await apiPost('/api/purchase-invoices/share-links', { invoiceIds: selected.map((invoice) => invoice.id) })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.error || 'Unable to prepare selected invoices')
    const shareUrlById = new Map<string, string>((payload.links || []).map((link: { invoiceId: string; shareUrl: string }) => [link.invoiceId, link.shareUrl]))
    const { default: QRCode } = await import('qrcode')
    const documents = await Promise.all(selected.map(async (invoice) => {
      const shareUrl = shareUrlById.get(invoice.id)
      if (!shareUrl) throw new Error(`Unable to prepare ${invoice.internalNumber}`)
      const qrDataUrl = await QRCode.toDataURL(shareUrl, { errorCorrectionLevel: 'H', margin: 1, width: 512 })
      return renderPurchaseInvoiceDocument(invoice as PurchaseInvoiceDocumentData, payload.company as PurchaseInvoiceCompany | null, shareUrl, qrDataUrl)
    }))
    return combinePurchaseInvoiceDocuments(documents)
  }

  const openBatchPreview = async () => {
    setBatchBusy(true)
    try {
      setBatchDocumentHtml(await buildBatchDocument())
      setBatchDialogOpen(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to prepare selected invoices')
    } finally {
      setBatchBusy(false)
    }
  }

  const printBatchInvoices = () => {
    const printWindow = batchPreviewRef.current?.contentWindow
    if (!printWindow || !batchDocumentHtml) return
    printWindow.focus()
    printWindow.print()
  }

  const downloadBatchInvoices = async () => {
    if (!batchDocumentHtml) return
    setBatchBusy(true)
    try {
      const fileName = `purchase-invoices-${new Date().toISOString().slice(0, 10)}.pdf`
      await downloadPurchaseInvoicePdf(batchDocumentHtml, fileName, {}, async blob => { await persistGeneratedReport({ module: 'purchase-invoice-report-downloads', fileName, blob }) })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to download selected invoices')
    } finally {
      setBatchBusy(false)
    }
  }

  const toggleReportAsset = (key: string) => setReportAssetIds((current) => current.includes(key) ? current.filter((id) => id !== key) : [...current, key])

  const selectVisibleReportAssets = () => setReportAssetIds((current) => Array.from(new Set([...current, ...matchingReportAssets.map((asset) => asset.key)])))

  const clearReportFilters = () => {
    setReportSearch('')
    setReportAssetSearch('')
    setReportAssetIds([])
    setReportDateFrom('')
    setReportDateTo('')
    setReportAmountMin('')
    setReportAmountMax('')
    setReportStatusFilter('POSTED')
  }

  const prepareReportEntries = () => buildPurchaseInvoiceReportEntries(
    reportInvoices,
    Object.fromEntries(assetOptions.map((asset) => [asset.key, asset.label])),
  )

  const openReportPreview = async () => {
    if (!reportAssetIds.length) return toast.error('Select at least one truck or trailer for the report')
    if (!reportInvoices.length) return toast.error('No invoices match the selected vehicles and filters')
    if (!reportShareUrl) return toast.error('Refresh the report data before generating its share link')
    setReportBusy(true)
    try {
      const selectedAssets = assetOptions.filter((asset) => reportAssetIds.includes(asset.key)).map((asset) => asset.label)
      const generatedAt = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Riyadh', dateStyle: 'medium', timeStyle: 'short' })
      const period = (reportDateFrom ? formatDate(reportDateFrom + 'T12:00:00') : 'All dates') + ' – ' + (reportDateTo ? formatDate(reportDateTo + 'T12:00:00') : 'Present')
      const statusLabel = reportStatusFilter === 'ALL' ? 'Posted and reversed' : reportStatusFilter === 'VOID' ? 'Reversed' : 'Posted'
      const qrDataUrl = await createPurchaseInvoiceReportQrDataUrl(reportShareUrl)
      setReportDocumentHtml(renderPurchaseInvoiceReportDocument({
        company,
        entries: prepareReportEntries(),
        assets: selectedAssets,
        period,
        statusLabel,
        invoiceCount: reportInvoices.length,
        expenseTotal: reportTotals.expense,
        vatTotal: reportTotals.vat,
        payableTotal: reportTotals.payable,
        generatedAt,
        shareUrl: reportShareUrl,
        qrDataUrl,
      }))
      setReportDialogOpen(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to prepare the vehicle report')
    } finally {
      setReportBusy(false)
    }
  }

  const printPurchaseInvoiceReport = () => {
    const printWindow = reportPreviewRef.current?.contentWindow
    if (!printWindow || !reportDocumentHtml) return
    printWindow.focus()
    printWindow.print()
  }

  const downloadPurchaseInvoiceReport = async () => {
    if (!reportDocumentHtml) return
    setReportBusy(true)
    try {
      const fileName = `vehicle-purchase-invoice-report-${new Date().toISOString().slice(0, 10)}.pdf`
      await downloadPurchaseInvoicePdf(reportDocumentHtml, fileName, {
        orientation: 'portrait', pageWidthPx: 794, pageHeightPx: 1123,
      }, async blob => { await persistGeneratedReport({ module: 'purchase-invoice-report-downloads', fileName, blob }) })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Unable to download the purchase invoice report')
    } finally {
      setReportBusy(false)
    }
  }

  const tabButton = (key: Tab, label: string, Icon: typeof FileText, count?: number) => (
    <button key={key} type="button" onClick={() => { setTab(key); setSearch(''); setLedgerSelection(null) }} aria-pressed={tab === key} className={`flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3.5 py-2.5 text-sm font-medium transition sm:px-4 ${tab === key ? 'bg-slate-950 text-white shadow-sm dark:bg-white dark:text-slate-950' : 'text-muted-foreground hover:bg-muted/80 hover:text-foreground'}`}>
      <Icon className="h-4 w-4" /><LocalizedText>{label}</LocalizedText>
      {count !== undefined && <span className={`rounded-full px-2 py-0.5 text-[11px] tabular-nums ${tab === key ? 'bg-white/15 text-current dark:bg-slate-950/10' : 'bg-muted text-muted-foreground'}`}>{count.toLocaleString()}</span>}
    </button>
  )

  useEffect(() => {
    const handleFleetDataChanged = () => { void loadData() }
    window.addEventListener('fleet:data-changed', handleFleetDataChanged)
    return () => window.removeEventListener('fleet:data-changed', handleFleetDataChanged)
  }, [])

  if (permissionsLoading || loading) return <div className="flex min-h-[55vh] items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>
  if (!canRead) return <div className="container mx-auto p-6"><Card><CardContent className="py-12 text-center"><ShieldCheck className="mx-auto mb-3 h-9 w-9 text-muted-foreground" /><p className="font-semibold"><LocalizedText>You do not have access to purchase invoices</LocalizedText></p></CardContent></Card></div>
  if (entryMode && !canWrite) return <div className="container mx-auto p-6"><Card><CardContent className="py-12 text-center"><ShieldCheck className="mx-auto mb-3 h-9 w-9 text-muted-foreground" /><p className="font-semibold"><LocalizedText>You do not have permission to create purchase invoices or vendors</LocalizedText></p><Button className="mt-4" variant="outline" onClick={closeEntry}><LocalizedText>Back to invoices</LocalizedText></Button></CardContent></Card></div>


  return (
    <div className="container mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      {!entryMode && <>
      <header className="relative isolate overflow-hidden rounded-[28px] border border-slate-200/80 bg-gradient-to-br from-white via-slate-50 to-indigo-50/70 p-5 shadow-sm dark:border-slate-800 dark:from-slate-950 dark:via-slate-950 dark:to-indigo-950/30 sm:p-7">
        <div aria-hidden="true" className="pointer-events-none absolute -end-12 -top-24 -z-10 h-64 w-64 rounded-full bg-indigo-400/10 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-36 start-1/3 -z-10 h-64 w-64 rounded-full bg-sky-300/10 blur-3xl" />
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start gap-4">
            <div className="hidden rounded-2xl border border-indigo-200/70 bg-white/80 p-3.5 text-indigo-700 shadow-sm backdrop-blur dark:border-indigo-400/20 dark:bg-slate-900/80 dark:text-indigo-300 sm:block"><Receipt className="h-6 w-6" /></div>
            <div className="min-w-0">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-indigo-700 dark:text-indigo-300"><span className="rounded-full bg-indigo-500/10 px-2.5 py-1"><LocalizedText>Fleet finance</LocalizedText></span><span className="text-slate-400">/</span><LocalizedText>Accounts payable</LocalizedText></div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-950 dark:text-white sm:text-3xl"><LocalizedText>Purchase invoices</LocalizedText></h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-300"><LocalizedText>Record supplier costs against each truck or trailer, keep VAT separate, and follow every payable from one controlled ledger.</LocalizedText></p>
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /><LocalizedText>Audit-ready postings</LocalizedText></span>
                <span className="hidden h-3 w-px bg-slate-300 dark:bg-slate-700 sm:block" />
                <span><LocalizedText>A4 invoices · QR-linked PDFs</LocalizedText></span>
              </div>
            </div>
          </div>
          <div className="flex w-full flex-col gap-2 sm:flex-row lg:w-auto lg:shrink-0">
            <Button variant="outline" className="h-11 border-slate-300/80 bg-white/70 shadow-sm backdrop-blur hover:bg-white dark:border-slate-700 dark:bg-slate-900/70 dark:hover:bg-slate-900" onClick={() => openVendorEntry()} disabled={!canWrite}><Building2 className="me-2 h-4 w-4" /><LocalizedText>Add vendor</LocalizedText></Button>
            <Button className="h-11 shadow-sm" onClick={openInvoiceEntry} disabled={!canWrite}><FilePlus2 className="me-2 h-4 w-4" /><LocalizedText>New invoice</LocalizedText></Button>
          </div>
        </div>
      </header>

      {dataError && <Card className="border-destructive/40"><CardContent className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between"><p className="text-sm text-destructive">{dataError}</p><Button variant="outline" size="sm" onClick={() => { setLoading(true); void loadData() }}><LocalizedText>Try again</LocalizedText></Button></CardContent></Card>}

      <section aria-label={t('Accounts overview')} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard icon={FileText} label="Posted invoices" value={summary.invoiceCount.toLocaleString()} foot="All posted purchase invoices" tone="blue" />
        <MetricCard icon={Calculator} label="Vehicle expenses" value={formatCurrency(summary.subtotal)} foot="Before input VAT" tone="violet" />
        <MetricCard icon={ShieldCheck} label="Input VAT" value={formatCurrency(summary.vatTotal)} foot="Recorded separately for VAT invoices" tone="amber" />
        <MetricCard icon={Building2} label="Vendor payables" value={formatCurrency(summary.payableTotal)} foot="Posted invoice total · before payments" tone="emerald" />
      </section>

      <Card className="overflow-hidden rounded-[26px] border-slate-200/80 bg-white/75 shadow-sm backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/65">
        <CardHeader className="gap-5 border-b border-border/60 bg-gradient-to-r from-slate-50/80 to-white/50 pb-4 dark:from-slate-900/70 dark:to-slate-950/40">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div><div className="flex items-center gap-2"><CardTitle className="text-lg tracking-tight"><LocalizedText>Accounts & invoices</LocalizedText></CardTitle><Badge variant="outline" className="rounded-full bg-white/60 text-[10px] font-medium dark:bg-slate-900/60"><LocalizedText>Ledger</LocalizedText></Badge></div><p className="mt-1 text-sm text-muted-foreground"><LocalizedText>Every posted invoice is balanced and traceable to its vehicle and vendor.</LocalizedText></p></div>
             {tab !== 'reports' && <div className="relative w-full lg:max-w-md"><Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('Invoice no., vendor, truck, trailer, or description')} className="h-11 rounded-xl border-slate-200 bg-white/85 ps-9 shadow-sm dark:border-slate-700 dark:bg-slate-950/70" /></div>}
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1" aria-label={t('Account sections')}>
            {tabButton('invoices', 'Invoices', FileText, invoices.length)}
            {tabButton('reports', 'Vehicle reports', FileBarChart)}
            {tabButton('vehicle-accounts', 'Truck & trailer accounts', Truck, vehicleAccounts.length)}
            {tabButton('vendor-accounts', 'Vendor accounts', Building2, vendorAccounts.length)}
            {tabButton('vat', 'Input VAT', ShieldCheck)}
          </div>
        </CardHeader>

        <CardContent className="p-4 sm:p-6">
          {tab === 'invoices' && <>
            <div className="mb-5 rounded-2xl border border-slate-200/80 bg-slate-50/75 p-4 dark:border-slate-800 dark:bg-slate-900/45 sm:p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><div className="rounded-lg bg-primary/10 p-2 text-primary"><Filter className="h-4 w-4" /></div><div><h3 className="text-sm font-semibold"><LocalizedText>Find and filter invoices</LocalizedText></h3><p className="text-xs text-muted-foreground"><LocalizedText>Search by date, payable amount, status, or invoice details.</LocalizedText></p></div></div><Button type="button" variant="ghost" size="sm" onClick={resetInvoiceFilters} disabled={!hasInvoiceCriteria}><X className="me-1 h-3.5 w-3.5" /><LocalizedText>Clear filters</LocalizedText></Button></div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="space-y-1.5"><Label htmlFor="invoice-status-filter" className="text-xs text-muted-foreground"><LocalizedText>Status</LocalizedText></Label><select id="invoice-status-filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"><option value="ALL">{t('All statuses')}</option><option value="POSTED">{t('Posted')}</option><option value="VOID">{t('Reversed')}</option></select></div>
                <div className="space-y-1.5"><Label htmlFor="invoice-date-from" className="text-xs text-muted-foreground"><LocalizedText>Invoice date from</LocalizedText></Label><div className="relative"><CalendarDays className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input id="invoice-date-from" type="date" value={invoiceDateFrom} max={invoiceDateTo || undefined} onChange={(event) => setInvoiceDateFrom(event.target.value)} className="ps-9" /></div></div>
                <div className="space-y-1.5"><Label htmlFor="invoice-date-to" className="text-xs text-muted-foreground"><LocalizedText>Invoice date to</LocalizedText></Label><div className="relative"><CalendarDays className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input id="invoice-date-to" type="date" value={invoiceDateTo} min={invoiceDateFrom || undefined} onChange={(event) => setInvoiceDateTo(event.target.value)} className="ps-9" /></div></div>
                <div className="space-y-1.5"><Label htmlFor="invoice-amount-min" className="text-xs text-muted-foreground"><LocalizedText>Minimum amount (SAR)</LocalizedText></Label><Input id="invoice-amount-min" type="number" min="0" max={invoiceAmountMax || undefined} step="0.01" inputMode="decimal" placeholder={t('Any amount')} value={invoiceAmountMin} onChange={(event) => setInvoiceAmountMin(event.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="invoice-amount-max" className="text-xs text-muted-foreground"><LocalizedText>Maximum amount (SAR)</LocalizedText></Label><Input id="invoice-amount-max" type="number" min={invoiceAmountMin || '0'} step="0.01" inputMode="decimal" placeholder={t('Any amount')} value={invoiceAmountMax} onChange={(event) => setInvoiceAmountMax(event.target.value)} /></div>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3"><p className="text-xs text-muted-foreground">{filteredInvoices.length} <LocalizedText>matching invoices</LocalizedText></p><p className="text-xs text-muted-foreground"><LocalizedText>Amount filters use the total payable including VAT.</LocalizedText></p></div>
            </div>
            {filteredInvoices.length > 0 && <div className="mb-3 flex flex-col gap-3 rounded-2xl border border-indigo-200/70 bg-indigo-50/55 p-3.5 dark:border-indigo-400/20 dark:bg-indigo-950/20 sm:flex-row sm:items-center sm:justify-between">
              <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={allFilteredInvoicesSelected} onChange={toggleAllFilteredInvoices} className="h-4 w-4 rounded border-input accent-primary" /><span><LocalizedText>Select all matching</LocalizedText> ({filteredInvoices.length})</span></label>
              <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">{selectedInvoiceIds.length} <LocalizedText>selected · batch limit 50</LocalizedText></span>{selectedInvoiceIds.length > 0 && <><Button type="button" size="sm" className="shadow-sm" onClick={() => void openBatchPreview()} disabled={batchBusy}><Printer className="me-2 h-4 w-4" />{batchBusy ? <LocalizedText>Preparing…</LocalizedText> : <LocalizedText>Preview selected</LocalizedText>}</Button><Button type="button" variant="ghost" size="sm" onClick={() => setSelectedInvoiceIds([])}><LocalizedText>Clear selection</LocalizedText></Button></>}</div>
            </div>}
            {filteredInvoices.length === 0 ? <EmptyState title={hasInvoiceCriteria ? 'No matching invoices' : 'Search to view invoices'} description={hasInvoiceCriteria ? 'No invoices match these search and filter values. Try adjusting the date range or amount.' : 'Invoices are kept out of the list until you search or set a filter. Search by invoice number, supplier, description, truck or trailer.'} icon={hasInvoiceCriteria ? Receipt : Search} /> : <>
              <div className="hidden overflow-hidden rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-950/40 md:block">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[980px] text-sm">
                    <thead className="bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-900/70 dark:text-slate-400">
                      <tr><th className="w-12 px-4 py-3 text-start"><span className="sr-only"><LocalizedText>Select invoice</LocalizedText></span></th><th className="px-4 py-3 text-start"><LocalizedText>Invoice / vendor</LocalizedText></th><th className="px-4 py-3 text-start"><LocalizedText>Vehicle account</LocalizedText></th><th className="px-4 py-3 text-start"><LocalizedText>Invoice date</LocalizedText></th><th className="px-4 py-3 text-end"><LocalizedText>Expense</LocalizedText></th><th className="px-4 py-3 text-end"><LocalizedText>VAT</LocalizedText></th><th className="px-4 py-3 text-end"><LocalizedText>Payable</LocalizedText></th><th className="px-4 py-3 text-start"><LocalizedText>Status</LocalizedText></th><th className="w-24 px-4 py-3"><span className="sr-only"><LocalizedText>Actions</LocalizedText></span></th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredInvoices.map((invoice) => {
                        const assets = getInvoiceAssets(invoice)
                        const selected = selectedInvoiceIds.includes(invoice.id)
                        return <tr key={invoice.id} className={`transition-colors ${selected ? 'bg-indigo-50/60 dark:bg-indigo-950/20' : 'hover:bg-slate-50/70 dark:hover:bg-slate-900/40'}`}>
                          <td className="px-4 py-3.5"><input aria-label={`${t('Select')} ${invoice.internalNumber}`} type="checkbox" checked={selected} onChange={() => toggleInvoiceSelection(invoice.id)} className="h-4 w-4 rounded border-input accent-primary" /></td>
                          <td className="px-4 py-3.5"><button type="button" onClick={() => setSelectedInvoice(invoice)} className="group text-start"><span className="font-semibold text-slate-900 group-hover:text-primary dark:text-slate-100">{invoice.internalNumber}</span><span className="mt-1 block max-w-56 truncate text-xs text-muted-foreground">{invoice.vendor.name}{invoice.vendorInvoiceNumber ? ` · ${invoice.vendorInvoiceNumber}` : ''}</span></button></td>
                          <td className="px-4 py-3.5"><p className="max-w-48 truncate font-medium">{assets.slice(0, 2).join(', ') || '—'}{assets.length > 2 ? ` +${assets.length - 2}` : ''}</p><p className="mt-1 text-xs text-muted-foreground">{invoice.lines.length} <LocalizedText>expense lines</LocalizedText></p></td>
                          <td className="px-4 py-3.5 whitespace-nowrap">{formatDate(invoice.invoiceDate)}<p className="mt-1 text-xs text-muted-foreground">{invoice.isVatInvoice ? `${invoice.vatRate}% VAT` : t('No VAT')}</p></td>
                          <td className="px-4 py-3.5 text-end tabular-nums">{formatCurrency(invoice.subtotal)}</td>
                          <td className="px-4 py-3.5 text-end tabular-nums text-muted-foreground">{formatCurrency(invoice.vatTotal)}</td>
                          <td className="px-4 py-3.5 text-end font-semibold tabular-nums">{formatCurrency(invoice.grandTotal)}</td>
                          <td className="px-4 py-3.5"><StatusBadge status={invoice.status} /></td>
                          <td className="px-4 py-3.5 text-end"><Button type="button" variant="ghost" size="sm" onClick={() => setSelectedInvoice(invoice)}><LocalizedText>View</LocalizedText></Button></td>
                        </tr>
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="space-y-3 md:hidden">
                {filteredInvoices.map((invoice) => {
                  const assets = getInvoiceAssets(invoice)
                  const selected = selectedInvoiceIds.includes(invoice.id)
                  return <article key={invoice.id} className={`rounded-2xl border p-4 shadow-sm transition ${selected ? 'border-indigo-300 bg-indigo-50/50 dark:border-indigo-500/40 dark:bg-indigo-950/20' : 'border-slate-200/80 bg-white/80 dark:border-slate-800 dark:bg-slate-950/45'}`}>
                    <div className="flex items-start gap-3">
                      <input aria-label={`${t('Select')} ${invoice.internalNumber}`} type="checkbox" checked={selected} onChange={() => toggleInvoiceSelection(invoice.id)} className="mt-1 h-4 w-4 shrink-0 rounded border-input accent-primary" />
                      <button type="button" onClick={() => setSelectedInvoice(invoice)} className="min-w-0 flex-1 text-start">
                        <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold tracking-tight">{invoice.internalNumber}</span><StatusBadge status={invoice.status} /></div>
                        <p className="mt-1 truncate text-sm text-muted-foreground">{invoice.vendor.name}{invoice.vendorInvoiceNumber ? ` · ${invoice.vendorInvoiceNumber}` : ''}</p>
                      </button>
                    </div>
                    <div className="mt-4 grid grid-cols-2 gap-3 border-y border-slate-100 py-3 text-sm dark:border-slate-800">
                      <div><p className="text-[11px] uppercase tracking-wide text-muted-foreground"><LocalizedText>Invoice date</LocalizedText></p><p className="mt-1 font-medium">{formatDate(invoice.invoiceDate)}</p></div>
                      <div className="min-w-0"><p className="text-[11px] uppercase tracking-wide text-muted-foreground"><LocalizedText>Vehicle account</LocalizedText></p><p className="mt-1 truncate font-medium">{assets.slice(0, 2).join(', ') || '—'}{assets.length > 2 ? ` +${assets.length - 2}` : ''}</p></div>
                    </div>
                    <div className="mt-3 flex items-end justify-between gap-3"><div className="flex gap-4 text-xs text-muted-foreground"><span><LocalizedText>Expense</LocalizedText> {formatCurrency(invoice.subtotal)}</span><span><LocalizedText>VAT</LocalizedText> {formatCurrency(invoice.vatTotal)}</span></div><div className="text-end"><p className="text-[11px] uppercase tracking-wide text-muted-foreground"><LocalizedText>Total payable</LocalizedText></p><p className="mt-0.5 font-bold tabular-nums">{formatCurrency(invoice.grandTotal)}</p></div></div>
                    <Button type="button" variant="ghost" size="sm" className="mt-2 h-8 px-0 text-primary" onClick={() => setSelectedInvoice(invoice)}><LocalizedText>Open invoice</LocalizedText><span className="ms-1" aria-hidden="true">→</span></Button>
                  </article>
                })}
              </div>
            </>}
            {invoices.length >= 500 && <p className="mt-4 text-xs text-muted-foreground"><LocalizedText>Showing the most recent 500 invoices. Account balances include all posted and reversed entries.</LocalizedText></p>}
          </>}

          {tab === 'reports' && <>
            <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-indigo-200/70 bg-gradient-to-r from-indigo-50/80 via-white/70 to-sky-50/70 p-4 dark:border-indigo-400/20 dark:from-indigo-950/25 dark:via-slate-950/30 dark:to-sky-950/20 sm:flex-row sm:items-center sm:justify-between sm:p-5">
              <div className="flex items-start gap-3"><div className="rounded-xl border border-indigo-200/70 bg-white/80 p-2.5 text-indigo-700 shadow-sm dark:border-indigo-400/20 dark:bg-slate-900/70 dark:text-indigo-300"><FileBarChart className="h-5 w-5" /></div><div><h3 className="font-semibold"><LocalizedText>Purchase invoice report</LocalizedText></h3><p className="mt-1 max-w-2xl text-sm text-muted-foreground"><LocalizedText>Select one or more trucks or trailers to create a journal-style report of their expense debits, separate input VAT, and vendor payable credits.</LocalizedText></p></div></div>
              <Button type="button" onClick={openReportPreview} disabled={!reportInvoices.length || reportBusy || reportLoading} className="shrink-0 shadow-sm"><FileBarChart className="me-2 h-4 w-4" /><LocalizedText>Preview report</LocalizedText></Button>
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,.82fr)]">
              <section className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/70 dark:border-slate-800 dark:bg-slate-950/35">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 p-4"><div><h3 className="font-semibold"><LocalizedText>Select truck and trailer accounts</LocalizedText></h3><p className="mt-1 text-xs text-muted-foreground"><LocalizedText>Choose one vehicle for a single-asset report, or combine any number of trucks and trailers.</LocalizedText></p></div><Badge variant="secondary" className="rounded-full">{reportAssetIds.length} <LocalizedText>selected</LocalizedText></Badge></div>
                <div className="space-y-3 p-4">
                  <div className="relative"><Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input value={reportAssetSearch} onChange={(event) => setReportAssetSearch(event.target.value)} placeholder={t('Search trucks and trailers')} className="ps-9" /></div>
                  <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" onClick={selectVisibleReportAssets} disabled={!matchingReportAssets.length}><CheckCheck className="me-2 h-4 w-4" /><LocalizedText>Select all shown</LocalizedText></Button><Button type="button" variant="ghost" size="sm" onClick={() => setReportAssetIds([])} disabled={!reportAssetIds.length}><X className="me-1 h-4 w-4" /><LocalizedText>Clear vehicles</LocalizedText></Button></div>
                  <div className="max-h-[360px] space-y-4 overflow-y-auto rounded-xl border bg-background/60 p-3">
                    {(['TRUCK', 'TRAILER'] as const).map((type) => {
                      const options = matchingReportAssets.filter((asset) => asset.type === type)
                      if (!options.length) return null
                      return <fieldset key={type} className="space-y-1.5"><legend className="sticky top-0 z-10 mb-2 rounded-md bg-background/95 px-1 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground backdrop-blur">{type === 'TRUCK' ? <LocalizedText>Trucks</LocalizedText> : <LocalizedText>Trailers</LocalizedText>} · {options.length}</legend>{options.map((asset) => <label key={asset.key} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm transition ${reportAssetIds.includes(asset.key) ? 'border-indigo-300 bg-indigo-50/70 dark:border-indigo-500/40 dark:bg-indigo-950/25' : 'border-transparent hover:bg-muted/70'}`}><input type="checkbox" checked={reportAssetIds.includes(asset.key)} onChange={() => toggleReportAsset(asset.key)} className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary" /><span className="min-w-0">{asset.label}</span></label>)}</fieldset>
                    })}
                    {!matchingReportAssets.length && <p className="py-8 text-center text-sm text-muted-foreground"><LocalizedText>No trucks or trailers match this search.</LocalizedText></p>}
                  </div>
                  {reportAssetIds.length > 0 && <p className="text-xs text-muted-foreground">{assetOptions.filter((asset) => reportAssetIds.includes(asset.key)).slice(0, 4).map((asset) => asset.label).join(' · ')}{reportAssetIds.length > 4 ? ` · +${reportAssetIds.length - 4}` : ''}</p>}
                </div>
              </section>

              <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-slate-50/65 p-4 dark:border-slate-800 dark:bg-slate-900/35">
                <div className="flex items-center justify-between gap-3"><div><h3 className="font-semibold"><LocalizedText>Report filters</LocalizedText></h3><p className="mt-1 text-xs text-muted-foreground"><LocalizedText>Search invoices and narrow the vehicle expense period and amounts.</LocalizedText></p></div><Button type="button" variant="ghost" size="sm" onClick={clearReportFilters}><X className="me-1 h-3.5 w-3.5" /><LocalizedText>Reset</LocalizedText></Button></div>
                <div className="relative"><Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input value={reportSearch} onChange={(event) => setReportSearch(event.target.value)} placeholder={t('Invoice no., vendor, asset, or description')} className="ps-9" /></div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5"><Label htmlFor="purchase-report-status" className="text-xs text-muted-foreground"><LocalizedText>Invoice status</LocalizedText></Label><select id="purchase-report-status" value={reportStatusFilter} onChange={(event) => setReportStatusFilter(event.target.value as 'POSTED' | 'VOID' | 'ALL')} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"><option value="POSTED">{t('Posted only')}</option><option value="ALL">{t('Posted and reversed')}</option><option value="VOID">{t('Reversed only')}</option></select></div>
                  <div className="space-y-1.5"><Label className="text-xs text-muted-foreground"><LocalizedText>Matching invoices</LocalizedText></Label><div className="flex h-10 items-center rounded-lg border bg-background px-3 text-sm font-semibold tabular-nums">{reportInvoices.length}</div></div>
                  <div className="space-y-1.5"><Label htmlFor="purchase-report-from" className="text-xs text-muted-foreground"><LocalizedText>Date from</LocalizedText></Label><Input id="purchase-report-from" type="date" max={reportDateTo || undefined} value={reportDateFrom} onChange={(event) => setReportDateFrom(event.target.value)} /></div>
                  <div className="space-y-1.5"><Label htmlFor="purchase-report-to" className="text-xs text-muted-foreground"><LocalizedText>Date to</LocalizedText></Label><Input id="purchase-report-to" type="date" min={reportDateFrom || undefined} value={reportDateTo} onChange={(event) => setReportDateTo(event.target.value)} /></div>
                  <div className="space-y-1.5"><Label htmlFor="purchase-report-min" className="text-xs text-muted-foreground"><LocalizedText>Minimum payable (SAR)</LocalizedText></Label><Input id="purchase-report-min" type="number" min="0" max={reportAmountMax || undefined} step="0.01" inputMode="decimal" placeholder={t('Any amount')} value={reportAmountMin} onChange={(event) => setReportAmountMin(event.target.value)} /></div>
                  <div className="space-y-1.5"><Label htmlFor="purchase-report-max" className="text-xs text-muted-foreground"><LocalizedText>Maximum payable (SAR)</LocalizedText></Label><Input id="purchase-report-max" type="number" min={reportAmountMin || '0'} step="0.01" inputMode="decimal" placeholder={t('Any amount')} value={reportAmountMax} onChange={(event) => setReportAmountMax(event.target.value)} /></div>
                </div>
                <p className="rounded-xl border border-slate-200/80 bg-white/80 p-3 text-xs leading-5 text-muted-foreground dark:border-slate-800 dark:bg-slate-950/50"><LocalizedText>Amount filters use the selected vehicles’ matching invoice lines, including VAT. Reversed invoices can be included for audit, but are excluded from posted totals.</LocalizedText></p>
              </section>
            </div>

            {reportAssetIds.length > 0 && reportLoading && <div className="mt-4 flex items-center gap-2 rounded-xl border bg-muted/30 px-4 py-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /><LocalizedText>Loading the complete invoice history for the selected vehicles…</LocalizedText></div>}
            {reportError && <div role="alert" className="mt-4 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{reportError}</div>}
            {reportAssetIds.length > 0 && !reportLoading && <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <MetricCard icon={FileText} label="Matching invoices" value={reportInvoices.length.toLocaleString()} foot="For the selected vehicles and filters" tone="blue" />
              <MetricCard icon={Truck} label="Vehicle expense" value={formatCurrency(reportTotals.expense)} foot="Posted expense debits · excluding VAT" tone="violet" />
              <MetricCard icon={ShieldCheck} label="Input VAT" value={formatCurrency(reportTotals.vat)} foot="Posted VAT debits · separate account" tone="amber" />
              <MetricCard icon={Building2} label="Vendor payable" value={formatCurrency(reportTotals.payable)} foot="Posted credits · balances with debits" tone="emerald" />
            </div>}

            <div className="mt-4 flex flex-col gap-2 rounded-xl border border-border/70 bg-background/60 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"><p className="text-muted-foreground">{reportLoading ? <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /><LocalizedText>Checking all matching invoices…</LocalizedText></span> : reportInvoices.length ? <><strong className="text-foreground">{reportInvoices.length}</strong> <LocalizedText>matching invoices</LocalizedText></> : reportAssetIds.length ? <LocalizedText>No invoices match the selected vehicles and filters.</LocalizedText> : <LocalizedText>Select at least one truck or trailer and adjust the filters to find invoice entries.</LocalizedText>}</p><Button type="button" onClick={openReportPreview} disabled={!reportInvoices.length || reportBusy || reportLoading}><FileBarChart className="me-2 h-4 w-4" /><LocalizedText>Generate and preview</LocalizedText></Button></div>
          </>}

          {tab === 'vehicle-accounts' && <>
            <p className="mb-4 text-sm text-muted-foreground"><LocalizedText>Each truck and trailer has an expense account. Select an asset to see its complete invoice history and assigned costs.</LocalizedText></p>
            {filteredVehicleAccounts.length === 0 ? <EmptyState title="No active fleet assets found" description="Add trucks or trailers first, then their dedicated expense accounts will be available here." icon={Truck} /> : <AccountGrid rows={filteredVehicleAccounts} onSelect={(account) => openAccount(account, account.assetType!)} />}
          </>}

          {tab === 'vendor-accounts' && <>
            <p className="mb-4 text-sm text-muted-foreground"><LocalizedText>Vendor accounts show posted invoice payables. Payments are not recorded in this invoice-entry workflow yet.</LocalizedText></p>
            {filteredVendorAccounts.length === 0 ? <EmptyState title="No vendors found" description="Add a vendor before creating a purchase invoice." icon={Building2} action={canWrite ? <Button variant="outline" onClick={() => openVendorEntry()}><Plus className="me-2 h-4 w-4" /><LocalizedText>Add vendor</LocalizedText></Button> : undefined} /> : <AccountGrid rows={filteredVendorAccounts} onSelect={(account) => openAccount(account, 'VENDOR')} />}
          </>}

          {tab === 'vat' && <>
            <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
              <div className="rounded-2xl border border-amber-500/20 bg-amber-500/[0.04] p-5"><div className="flex items-center gap-3"><div className="rounded-xl bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300"><ShieldCheck className="h-5 w-5" /></div><div><p className="text-sm text-muted-foreground"><LocalizedText>Input VAT balance · Tax Authority</LocalizedText></p><p className="mt-1 text-2xl font-bold tabular-nums">{formatCurrency(inputVatBalance)}</p></div></div><p className="mt-4 text-xs leading-5 text-muted-foreground"><LocalizedText>VAT from supplier invoices is posted to a separate input-VAT account. It is not included in the vehicle expense amount.</LocalizedText></p><Button className="mt-4" variant="outline" onClick={() => setLedgerSelection({ type: 'VAT', id: 'input-vat', label: 'Input VAT · Tax Authority', code: 'TAX-INPUT-VAT', balance: inputVatBalance })}><BookOpen className="me-2 h-4 w-4" /><LocalizedText>View VAT ledger</LocalizedText></Button></div>
              <div className="rounded-2xl border border-border/70 p-5"><h3 className="font-semibold"><LocalizedText>Invoice tax totals</LocalizedText></h3><dl className="mt-4 space-y-3 text-sm"><SummaryRow label="Posted invoices" value={summary.invoiceCount.toLocaleString()} /><SummaryRow label="Expense amount excluding VAT" value={formatCurrency(summary.subtotal)} /><SummaryRow label="Input VAT recorded" value={formatCurrency(summary.vatTotal)} /><SummaryRow label="Vendor invoice totals" value={formatCurrency(summary.payableTotal)} strong /></dl><p className="mt-4 text-xs leading-5 text-muted-foreground"><LocalizedText>Totals exclude reversed invoices. No-VAT invoices post zero input VAT.</LocalizedText></p></div>
            </div>
          </>}
        </CardContent>
      </Card>

      <div className="flex items-start gap-3 rounded-2xl border border-emerald-200/70 bg-emerald-50/60 p-4 text-sm text-emerald-950/80 shadow-sm dark:border-emerald-500/20 dark:bg-emerald-950/20 dark:text-emerald-100/80"><BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" /><p><LocalizedText>Posting records the vehicle expense as a debit, input VAT as a separate debit when applicable, and the full invoice total as a vendor payable credit. Posted invoices are locked; authorized users can reverse them with an audit-safe counter-entry.</LocalizedText></p></div>
      </>}

      {entryMode && (
        <header className="flex flex-col gap-4 rounded-3xl border border-slate-200/80 bg-gradient-to-br from-white via-slate-50 to-indigo-50/60 p-5 shadow-sm dark:border-slate-800 dark:from-slate-950 dark:via-slate-950 dark:to-indigo-950/30 sm:flex-row sm:items-center sm:p-6">
          <Button type="button" variant="outline" onClick={closeEntry} className="h-10 w-fit rounded-xl bg-white/70 dark:bg-slate-900/70"><ArrowLeft className="me-2 h-4 w-4" /><LocalizedText>Back to invoices</LocalizedText></Button>
          <div className="min-w-0 sm:border-s sm:border-slate-200 sm:ps-5 dark:sm:border-slate-800">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-indigo-700 dark:text-indigo-300"><LocalizedText>Fleet finance</LocalizedText> / <LocalizedText>Accounts payable</LocalizedText></p>
            <h1 className="mt-1 text-xl font-bold tracking-tight sm:text-2xl">{entryMode === 'invoice' ? <LocalizedText>Enter purchase invoice</LocalizedText> : <LocalizedText>Add vendor</LocalizedText>}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{entryMode === 'invoice' ? <LocalizedText>Choose the supplier, enter tax details, then assign each cost to a vehicle.</LocalizedText> : <LocalizedText>Create a supplier record for purchase invoices.</LocalizedText>}</p>
          </div>
        </header>
      )}

      {entryMode === 'invoice' && (
        <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white/80 shadow-sm backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/65">
          <form onSubmit={submitInvoice}>
            <div className="space-y-6 px-5 py-5 sm:px-7">
              <section className="grid gap-4 rounded-2xl border border-slate-200/80 bg-white/70 p-4 dark:border-slate-800 dark:bg-slate-950/30 md:grid-cols-2 xl:grid-cols-4 sm:p-5">
                <div className="flex items-center gap-3 xl:col-span-4"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-100 text-xs font-bold text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300">01</span><div><h3 className="text-sm font-semibold"><LocalizedText>Supplier & invoice details</LocalizedText></h3><p className="mt-0.5 text-xs text-muted-foreground"><LocalizedText>Choose who issued the invoice and record its dates.</LocalizedText></p></div></div>
                <div className="space-y-2 xl:col-span-2"><Label><LocalizedText>Vendor</LocalizedText> *</Label><div className="flex gap-2"><div className="relative min-w-0 flex-1"><Input required value={vendorSearch || vendors.find((vendor) => vendor.id === invoiceForm.vendorId)?.name || ''} onFocus={() => setVendorPickerOpen(true)} onChange={(event) => { setVendorSearch(event.target.value); setVendorPickerOpen(true); setInvoiceForm((current) => ({ ...current, vendorId: '' })) }} placeholder="Search vendors" autoComplete="off" />{vendorPickerOpen && <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-52 overflow-y-auto rounded-xl border bg-popover p-1 shadow-xl">{vendors.filter((vendor) => vendor.isActive && (!vendorSearch || vendor.name.toLowerCase().includes(vendorSearch.toLowerCase()) || vendor.vatRegistration?.toLowerCase().includes(vendorSearch.toLowerCase()))).slice(0, 12).map((vendor) => <button key={vendor.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { setInvoiceForm((current) => ({ ...current, vendorId: vendor.id })); setVendorSearch(vendor.name); setVendorPickerOpen(false) }} className="block w-full rounded-lg px-3 py-2 text-start text-sm hover:bg-accent">{vendor.name}{vendor.vatRegistration ? <span className="ms-2 text-xs text-muted-foreground">VAT {vendor.vatRegistration}</span> : null}</button>)}{vendors.filter((vendor) => vendor.isActive && (!vendorSearch || vendor.name.toLowerCase().includes(vendorSearch.toLowerCase()) || vendor.vatRegistration?.toLowerCase().includes(vendorSearch.toLowerCase()))).length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground"><LocalizedText>No matching vendors</LocalizedText></p>}</div>}</div><Button type="button" variant="outline" size="icon" title="Add vendor" onClick={() => { setVendorPickerOpen(false); openVendorEntry(true) }}><Plus className="h-4 w-4" /></Button></div>{vendors.filter((vendor) => vendor.isActive).length === 0 && <p className="text-xs text-amber-700"><LocalizedText>Add a vendor before posting your first invoice.</LocalizedText></p>}</div>
                <div className="space-y-2"><Label><LocalizedText>Vendor invoice no.</LocalizedText></Label><Input value={invoiceForm.vendorInvoiceNumber} onChange={(event) => setInvoiceForm((current) => ({ ...current, vendorInvoiceNumber: event.target.value }))} placeholder="Invoice number from supplier" /></div>
                <div className="space-y-2"><Label><LocalizedText>Invoice date</LocalizedText> *</Label><Input type="date" required value={invoiceForm.invoiceDate} onChange={(event) => setInvoiceForm((current) => ({ ...current, invoiceDate: event.target.value }))} /></div>
                <div className="space-y-2"><Label><LocalizedText>Due date</LocalizedText></Label><Input type="date" value={invoiceForm.dueDate} onChange={(event) => setInvoiceForm((current) => ({ ...current, dueDate: event.target.value }))} /></div>
              </section>

              <section className="rounded-2xl border border-slate-200/80 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-900/35 sm:p-5">
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between"><div className="flex items-center gap-3"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-100 text-xs font-bold text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300">02</span><div><h3 className="font-semibold"><LocalizedText>Tax treatment</LocalizedText></h3><p className="mt-1 text-xs text-muted-foreground"><LocalizedText>Select the type shown on the supplier invoice.</LocalizedText></p></div></div><div className="flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm dark:border-slate-700 dark:bg-slate-950"><button type="button" aria-pressed={invoiceForm.isVatInvoice} onClick={() => setInvoiceForm((current) => ({ ...current, isVatInvoice: true }))} className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${invoiceForm.isVatInvoice ? 'bg-indigo-600 text-white shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}><LocalizedText>VAT invoice</LocalizedText></button><button type="button" aria-pressed={!invoiceForm.isVatInvoice} onClick={() => setInvoiceForm((current) => ({ ...current, isVatInvoice: false, pricesIncludeVat: false }))} className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${!invoiceForm.isVatInvoice ? 'bg-indigo-600 text-white shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}><LocalizedText>No VAT</LocalizedText></button></div></div>
                {invoiceForm.isVatInvoice ? <div className="mt-4 grid gap-4 sm:grid-cols-2"><div className="space-y-2"><Label><LocalizedText>VAT rate (%)</LocalizedText></Label><Input type="number" min="0" max="100" step="0.01" value={invoiceForm.vatRate} onChange={(event) => setInvoiceForm((current) => ({ ...current, vatRate: event.target.value }))} /><p className="text-xs text-muted-foreground"><LocalizedText>Saudi standard VAT default: 15%. Change only to match the invoice.</LocalizedText></p></div><div className="space-y-2"><Label><LocalizedText>Prices on invoice</LocalizedText></Label><select value={invoiceForm.pricesIncludeVat ? 'INCLUSIVE' : 'EXCLUSIVE'} onChange={(event) => setInvoiceForm((current) => ({ ...current, pricesIncludeVat: event.target.value === 'INCLUSIVE' }))} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"><option value="EXCLUSIVE">Before VAT · add VAT to unit price</option><option value="INCLUSIVE">VAT included · extract VAT from unit price</option></select></div></div> : <p className="mt-4 rounded-xl bg-muted/50 p-3 text-sm text-muted-foreground"><LocalizedText>No VAT will be added or posted to the input-VAT account for this invoice.</LocalizedText></p>}
              </section>

              <section className="space-y-3 rounded-2xl border border-slate-200/80 bg-white/70 p-4 dark:border-slate-800 dark:bg-slate-950/30 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-3"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-100 text-xs font-bold text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300">03</span><div><h3 className="font-semibold"><LocalizedText>Expense lines</LocalizedText></h3><p className="mt-1 text-xs text-muted-foreground"><LocalizedText>Assign each line to exactly one truck or trailer account.</LocalizedText></p></div></div><Button type="button" variant="outline" size="sm" className="rounded-xl" onClick={() => setInvoiceForm((current) => ({ ...current, lines: [...current.lines, blankLine()] }))}><Plus className="me-2 h-4 w-4" /><LocalizedText>Add line</LocalizedText></Button></div>
                {invoiceForm.lines.map((line, index) => {
                  const availableAssets = assetOptions.filter((asset) => asset.type === line.assetType)
                  const chosenAsset = availableAssets.find((asset) => asset.id === line.assetId)
                  const query = assetSearch[line.key] ?? chosenAsset?.label ?? ''
                  const matches = availableAssets.filter((asset) => !query || asset.label.toLowerCase().includes(query.toLowerCase()))
                  const totals = lineTotals(line)
                  return <div key={line.key} className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-900/40">
                    <div className="mb-3 flex items-center justify-between"><p className="text-sm font-semibold"><span className="me-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-white text-xs text-slate-600 shadow-sm dark:bg-slate-800 dark:text-slate-300">{index + 1}</span><LocalizedText>Expense line</LocalizedText></p>{invoiceForm.lines.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label="Remove line" onClick={() => setInvoiceForm((current) => ({ ...current, lines: current.lines.filter((row) => row.key !== line.key) }))}><X className="h-4 w-4" /></Button>}</div>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-12">
                      <div className="space-y-2 xl:col-span-3"><Label><LocalizedText>Expense category</LocalizedText></Label><select value={line.category} onChange={(event) => patchLine(line.key, { category: event.target.value as Category })} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm">{Object.entries(categoryLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></div>
                      <div className="space-y-2 xl:col-span-3"><Label><LocalizedText>Asset type</LocalizedText></Label><select value={line.assetType} onChange={(event) => { patchLine(line.key, { assetType: event.target.value as AssetType, assetId: '' }); setAssetSearch((current) => ({ ...current, [line.key]: '' })) }} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"><option value="TRUCK">Truck</option><option value="TRAILER">Trailer</option></select></div>
                      <div className="relative space-y-2 xl:col-span-6"><Label><LocalizedText>Search and select vehicle</LocalizedText> *</Label><Input value={query} onFocus={() => setActiveAssetLine(line.key)} onChange={(event) => { setActiveAssetLine(line.key); setAssetSearch((current) => ({ ...current, [line.key]: event.target.value })); patchLine(line.key, { assetId: '' }) }} placeholder={line.assetType === 'TRUCK' ? 'Search truck plate, make, or model' : 'Search trailer number'} autoComplete="off" />{activeAssetLine === line.key && <div className="absolute inset-x-0 top-full z-20 mt-1 max-h-52 overflow-y-auto rounded-xl border bg-popover p-1 shadow-xl">{matches.length ? matches.map((asset) => <button key={asset.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { patchLine(line.key, { assetType: asset.type, assetId: asset.id }); setAssetSearch((current) => ({ ...current, [line.key]: asset.label })); setActiveAssetLine(null) }} className="block w-full rounded-lg px-3 py-2 text-start text-sm hover:bg-accent">{asset.label}</button>) : <p className="px-3 py-3 text-sm text-muted-foreground"><LocalizedText>No matching vehicles</LocalizedText></p>}</div>}{line.assetId && <p className="text-xs text-emerald-700 dark:text-emerald-400"><LocalizedText>Assigned to separate</LocalizedText> {line.assetType.toLowerCase()} <LocalizedText>expense account</LocalizedText></p>}</div>
                      <div className="space-y-2 sm:col-span-2 xl:col-span-5"><Label><LocalizedText>Description</LocalizedText></Label><Input required value={line.description} onChange={(event) => patchLine(line.key, { description: event.target.value })} placeholder="Describe the service or item" /></div>
                      <div className="space-y-2 sm:col-span-2 xl:col-span-4"><Label><LocalizedText>Stock item (optional)</LocalizedText></Label><select value={line.inventoryItemId} onChange={(event) => patchLine(line.key, { inventoryItemId: event.target.value })} className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm"><option value=""><LocalizedText>Do not update stock</LocalizedText></option>{inventoryItems.map((item) => <option key={item.id} value={item.id}>{item.name}{item.partNumber ? ` · ${item.partNumber}` : ''} ({item.unit})</option>)}</select><p className="text-xs text-muted-foreground"><LocalizedText>Choose a stock item to receive this invoice quantity into inventory.</LocalizedText></p></div>
                      <div className="space-y-2 xl:col-span-2"><Label><LocalizedText>Quantity</LocalizedText></Label><Input required min="0.001" step="0.001" type="number" value={line.quantity} onChange={(event) => patchLine(line.key, { quantity: event.target.value })} /></div>
                      <div className="space-y-2 xl:col-span-2"><Label><LocalizedText>Unit price</LocalizedText></Label><Input required min="0" step="0.0001" type="number" value={line.unitPrice} onChange={(event) => patchLine(line.key, { unitPrice: event.target.value })} /></div>
                      <div className="flex items-end justify-between rounded-lg bg-background px-3 py-2 text-xs sm:col-span-2 xl:col-span-3"><span className="text-muted-foreground"><LocalizedText>Expense</LocalizedText> {formatCurrency(totals.net)}<br /><LocalizedText>VAT</LocalizedText> {formatCurrency(totals.vat)}</span><span className="text-end font-semibold">{formatCurrency(totals.total)}<br /><span className="font-normal text-muted-foreground"><LocalizedText>Line total</LocalizedText></span></span></div>
                    </div>
                  </div>
                })}
              </section>

              <div className="grid gap-4 lg:grid-cols-[1fr_340px]"><div className="space-y-2"><Label><LocalizedText>Invoice notes</LocalizedText></Label><Textarea value={invoiceForm.notes} onChange={(event) => setInvoiceForm((current) => ({ ...current, notes: event.target.value }))} placeholder="Optional notes for the accounting record" className="min-h-28 rounded-xl bg-white/80 dark:bg-slate-950/60" /></div><div className="rounded-2xl border border-indigo-200/70 bg-gradient-to-br from-indigo-50/80 to-white p-4 shadow-sm dark:border-indigo-400/20 dark:from-indigo-950/30 dark:to-slate-950/70 lg:sticky lg:top-4 lg:self-start sm:p-5"><div className="flex items-center justify-between gap-3"><h3 className="font-semibold"><LocalizedText>Posting preview</LocalizedText></h3><Calculator className="h-4 w-4 text-indigo-600 dark:text-indigo-300" /></div><dl className="mt-4 space-y-3 text-sm"><SummaryRow label="Vehicle expenses" value={formatCurrency(draftTotals.net)} /><SummaryRow label="Input VAT" value={formatCurrency(draftTotals.vat)} /><div className="border-t border-indigo-200/70 pt-3 dark:border-indigo-400/20"><SummaryRow label="Vendor payable" value={formatCurrency(draftTotals.total)} strong /></div></dl><p className="mt-3 text-xs leading-5 text-muted-foreground"><LocalizedText>These entries balance before they are posted. VAT is separated only for a VAT invoice.</LocalizedText></p></div></div>
            </div>
            <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t bg-background/95 px-5 py-4 backdrop-blur sm:px-7"><Button type="button" variant="outline" onClick={closeEntry} disabled={saving}><LocalizedText>Cancel</LocalizedText></Button><Button type="submit" disabled={saving || !canWrite || !vendors.some((vendor) => vendor.id === invoiceForm.vendorId)}>{saving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}<LocalizedText>Post invoice</LocalizedText></Button></div>
          </form>
        </section>
      )}

      {entryMode === 'vendor' && (
        <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white/80 shadow-sm backdrop-blur-xl dark:border-slate-800 dark:bg-slate-950/65">
          <form onSubmit={submitVendor}>
            <div className="flex items-start gap-3 border-b border-slate-200/70 px-5 py-4 dark:border-slate-800 sm:px-7"><div className="rounded-xl border border-emerald-200/70 bg-emerald-50 p-2.5 text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-950/40 dark:text-emerald-300"><Building2 className="h-5 w-5" /></div><div><h2 className="text-lg font-semibold tracking-tight"><LocalizedText>Vendor information</LocalizedText></h2><p className="mt-1 text-sm text-muted-foreground"><LocalizedText>Create a supplier account to use on purchase invoices.</LocalizedText></p></div></div>
            <div className="grid gap-4 p-5 sm:grid-cols-2 sm:p-7"><div className="space-y-2 sm:col-span-2"><Label><LocalizedText>Vendor name</LocalizedText> *</Label><Input required value={vendorForm.name} onChange={(event) => setVendorForm((current) => ({ ...current, name: event.target.value }))} /></div><div className="space-y-2"><Label><LocalizedText>VAT registration number</LocalizedText></Label><Input value={vendorForm.vatRegistration} onChange={(event) => setVendorForm((current) => ({ ...current, vatRegistration: event.target.value }))} /></div><div className="space-y-2"><Label><LocalizedText>Phone</LocalizedText></Label><Input value={vendorForm.phone} onChange={(event) => setVendorForm((current) => ({ ...current, phone: event.target.value }))} /></div><div className="space-y-2 sm:col-span-2"><Label><LocalizedText>Email</LocalizedText></Label><Input type="email" value={vendorForm.email} onChange={(event) => setVendorForm((current) => ({ ...current, email: event.target.value }))} /></div><div className="space-y-2 sm:col-span-2"><Label><LocalizedText>Address</LocalizedText></Label><Textarea value={vendorForm.address} onChange={(event) => setVendorForm((current) => ({ ...current, address: event.target.value }))} /></div></div>
            <div className="flex flex-wrap justify-end gap-2 border-t bg-background/95 px-5 py-4 sm:px-7"><Button type="button" variant="outline" onClick={closeEntry} disabled={saving}><LocalizedText>Cancel</LocalizedText></Button><Button type="submit" disabled={saving || !canWrite}>{saving && <Loader2 className="me-2 h-4 w-4 animate-spin" />}<LocalizedText>Save vendor</LocalizedText></Button></div>
          </form>
        </section>
      )}

      {!entryMode && <>
      <Dialog open={!!selectedInvoice} onOpenChange={(open) => { if (!open) setSelectedInvoice(null) }}>
        <DialogContent className="flex h-[95dvh] max-h-[95dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-3 sm:w-[96vw] sm:max-w-[96vw] sm:p-5"><DialogHeader className="shrink-0"><div className="flex items-center gap-2"><DialogTitle>{selectedInvoice?.internalNumber}</DialogTitle>{selectedInvoice && <StatusBadge status={selectedInvoice.status} />}</div><DialogDescription>{selectedInvoice?.vendor.name}{selectedInvoice?.vendorInvoiceNumber ? ` · ${selectedInvoice.vendorInvoiceNumber}` : ''}</DialogDescription></DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-slate-100">{invoicePdf.url ? <iframe ref={invoicePreviewRef} title={`${selectedInvoice?.internalNumber} invoice preview`} src={invoicePdf.url} className="h-full w-full bg-white" /> : <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /><LocalizedText>Preparing invoice PDF preview</LocalizedText></div>}</div>
          {selectedInvoice && <div className="max-h-48 shrink-0 overflow-y-auto"><FileUpload type="purchase-invoice" entityId={selectedInvoice.id} canUpload={canUpdate('purchase-invoices')} canDelete={canDelete('purchase-invoices')} /></div>}
          <DialogFooter className="shrink-0 flex-wrap gap-2 sm:justify-between">{selectedInvoice?.status === 'POSTED' && canReverse ? <Button variant="destructive" onClick={() => selectedInvoice && void reverseInvoice(selectedInvoice)} disabled={saving}><Undo2 className="me-2 h-4 w-4" /><LocalizedText>Reverse invoice</LocalizedText></Button> : <span />}{selectedInvoice?.status === 'VOID' && <p className="me-auto text-xs text-muted-foreground"><LocalizedText>This invoice is reversed; its original and counter-entry remain in the ledger.</LocalizedText></p>}<div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => void copyInvoiceShareLink()} disabled={!invoiceShareUrl}><Copy className="me-2 h-4 w-4" /><LocalizedText>Copy QR link</LocalizedText></Button><Button variant="outline" onClick={printSelectedInvoice} disabled={!invoicePdf.url}><Printer className="me-2 h-4 w-4" /><LocalizedText>Print</LocalizedText></Button><Button onClick={() => void downloadSelectedInvoice()} disabled={!invoicePdf.url || saving}><Download className="me-2 h-4 w-4" /><LocalizedText>Download PDF</LocalizedText></Button><Button variant="ghost" onClick={() => setSelectedInvoice(null)}><LocalizedText>Close</LocalizedText></Button></div></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchDialogOpen} onOpenChange={setBatchDialogOpen}>
        <DialogContent className="flex h-[95dvh] max-h-[95dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-3 sm:w-[96vw] sm:max-w-[96vw] sm:p-5"><DialogHeader className="shrink-0"><DialogTitle><LocalizedText>Batch invoice preview</LocalizedText> · {selectedInvoiceIds.length}</DialogTitle><DialogDescription><LocalizedText>Selected invoices are combined in one A4 document. Each page keeps its own invoice QR link.</LocalizedText></DialogDescription></DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-slate-100">{batchPdf.url ? <iframe ref={batchPreviewRef} title="Selected purchase invoices preview" src={batchPdf.url} className="h-full w-full bg-white" /> : <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{batchPdf.error || (batchPdf.loading ? 'Preparing combined PDF preview…' : 'No invoice document is prepared.')}</div>}</div>
          <DialogFooter className="shrink-0 flex-wrap gap-2"><Button type="button" variant="outline" onClick={printBatchInvoices} disabled={!batchPdf.url || batchBusy}><Printer className="me-2 h-4 w-4" /><LocalizedText>Print all</LocalizedText></Button><Button type="button" onClick={() => void downloadBatchInvoices()} disabled={!batchPdf.url || batchBusy}><Download className="me-2 h-4 w-4" />{batchBusy ? <LocalizedText>Preparing PDF…</LocalizedText> : <LocalizedText>Download combined PDF</LocalizedText>}</Button><Button type="button" variant="ghost" onClick={() => setBatchDialogOpen(false)}><LocalizedText>Close</LocalizedText></Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reportDialogOpen} onOpenChange={setReportDialogOpen}>
        <DialogContent className="flex h-[95dvh] max-h-[95dvh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-3 sm:w-[96vw] sm:max-w-[96vw] sm:p-5"><DialogHeader className="shrink-0"><DialogTitle><LocalizedText>Vehicle purchase invoice report</LocalizedText></DialogTitle><DialogDescription><LocalizedText>A4 portrait report with a scannable link to its online PDF. Vehicle expense and input VAT are debits; vendor payable is a credit.</LocalizedText></DialogDescription></DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-slate-100">{reportPdf.url ? <iframe ref={reportPreviewRef} title="Vehicle purchase invoice report preview" src={reportPdf.url} className="h-full w-full bg-white" /> : <div className="flex h-full items-center justify-center text-sm text-muted-foreground">{reportPdf.error || (reportPdf.loading ? 'Preparing report PDF preview…' : 'No report document is prepared.')}</div>}</div>
          <DialogFooter className="shrink-0 flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => void copyReportShareLink()} disabled={!reportShareUrl}><Copy className="me-2 h-4 w-4" /><LocalizedText>Copy report QR link</LocalizedText></Button><Button type="button" variant="outline" onClick={printPurchaseInvoiceReport} disabled={!reportPdf.url || reportBusy}><Printer className="me-2 h-4 w-4" /><LocalizedText>Print report</LocalizedText></Button><Button type="button" onClick={() => void downloadPurchaseInvoiceReport()} disabled={!reportPdf.url || reportBusy}><Download className="me-2 h-4 w-4" />{reportBusy ? <LocalizedText>Preparing PDF…</LocalizedText> : <LocalizedText>Download report PDF</LocalizedText>}</Button><Button type="button" variant="ghost" onClick={() => setReportDialogOpen(false)}><LocalizedText>Close</LocalizedText></Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!ledgerSelection} onOpenChange={(open) => { if (!open) setLedgerSelection(null) }}>
        <DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto"><DialogHeader><DialogTitle><LocalizedText>Account activity</LocalizedText></DialogTitle><DialogDescription>{ledgerSelection?.label} · {ledgerSelection?.code}</DialogDescription></DialogHeader><div className="flex items-center justify-between rounded-xl bg-muted/40 p-4"><span className="text-sm text-muted-foreground"><LocalizedText>Current posted balance</LocalizedText></span><strong className="text-lg tabular-nums">{formatCurrency(ledgerSelection?.type === 'VAT' ? inputVatBalance : ledgerSelection?.balance || 0)}</strong></div>{ledgerLoading ? <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div> : ledgerLines.length === 0 ? <EmptyState title="No account activity yet" description="Posted invoices assigned to this account will appear here." icon={Activity} /> : <div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[700px] text-sm"><thead className="bg-muted/50 text-xs uppercase text-muted-foreground"><tr><th className="p-3 text-start"><LocalizedText>Date / invoice</LocalizedText></th><th className="p-3 text-start"><LocalizedText>Vendor</LocalizedText></th><th className="p-3 text-start"><LocalizedText>Description</LocalizedText></th><th className="p-3 text-end"><LocalizedText>Debit</LocalizedText></th><th className="p-3 text-end"><LocalizedText>Credit</LocalizedText></th></tr></thead><tbody>{ledgerLines.map((line) => <tr key={line.id} className="border-t"><td className="p-3">{formatDate(line.date)}<p className="text-xs text-muted-foreground">{line.invoiceNumber}{line.vendorInvoiceNumber ? ` · ${line.vendorInvoiceNumber}` : ''}</p></td><td className="p-3">{line.vendor}</td><td className="p-3">{line.description}{line.category && <p className="text-xs text-muted-foreground">{categoryLabels[line.category]}</p>}</td><td className="p-3 text-end tabular-nums">{formatCurrency(line.debit)}</td><td className="p-3 text-end tabular-nums">{formatCurrency(line.credit)}</td></tr>)}</tbody></table></div>}<DialogFooter><Button variant="outline" onClick={() => setLedgerSelection(null)}><LocalizedText>Close</LocalizedText></Button></DialogFooter></DialogContent>
      </Dialog>
      </>}
    </div>
  )
}

function MetricCard({ icon: Icon, label, value, foot, tone }: { icon: typeof FileText; label: string; value: string; foot: string; tone: 'blue' | 'violet' | 'amber' | 'emerald' }) {
  const tones = {
    blue: 'border-blue-200/70 bg-blue-50/70 text-blue-700 dark:border-blue-400/15 dark:bg-blue-950/25 dark:text-blue-300',
    violet: 'border-violet-200/70 bg-violet-50/70 text-violet-700 dark:border-violet-400/15 dark:bg-violet-950/25 dark:text-violet-300',
    amber: 'border-amber-200/70 bg-amber-50/70 text-amber-700 dark:border-amber-400/15 dark:bg-amber-950/25 dark:text-amber-300',
    emerald: 'border-emerald-200/70 bg-emerald-50/70 text-emerald-700 dark:border-emerald-400/15 dark:bg-emerald-950/25 dark:text-emerald-300',
  }
  return <Card className="group overflow-hidden rounded-2xl border-slate-200/80 bg-white/75 shadow-sm backdrop-blur-xl transition duration-200 hover:-translate-y-0.5 hover:shadow-md dark:border-slate-800 dark:bg-slate-950/60">
    <CardContent className="relative flex min-h-32 items-start justify-between gap-4 p-4 sm:p-5">
      <div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><LocalizedText>{label}</LocalizedText></p><p className="mt-2 truncate text-2xl font-bold tracking-tight text-slate-950 tabular-nums dark:text-white">{value}</p><p className="mt-1.5 truncate text-xs text-muted-foreground"><LocalizedText>{foot}</LocalizedText></p></div>
      <div className={`rounded-xl border p-2.5 shadow-sm ${tones[tone]}`}><Icon className="h-5 w-5" /></div>
    </CardContent>
  </Card>
}

function AccountGrid({ rows, onSelect }: { rows: AccountRow[]; onSelect: (row: AccountRow) => void }) {
  return <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{rows.map((account) => <button key={`${account.assetType || 'VENDOR'}-${account.assetId || account.vendorId}`} onClick={() => onSelect(account)} className="group rounded-2xl border border-slate-200/80 bg-white/75 p-4 text-start shadow-sm backdrop-blur-xl transition hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-950/50 dark:hover:border-indigo-400/40"><div className="flex items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-3"><div className={`rounded-xl border p-2.5 ${account.assetType === 'TRAILER' ? 'border-orange-200 bg-orange-50 text-orange-700 dark:border-orange-400/20 dark:bg-orange-950/30 dark:text-orange-300' : account.assetType === 'TRUCK' ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-400/20 dark:bg-blue-950/30 dark:text-blue-300' : 'border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-400/20 dark:bg-violet-950/30 dark:text-violet-300'}`}>{account.assetType === 'TRAILER' ? <TrailerIcon className="h-4 w-4" /> : account.assetType === 'TRUCK' ? <Truck className="h-4 w-4" /> : <Building2 className="h-4 w-4" />}</div><div className="min-w-0"><p className="truncate font-semibold text-slate-900 dark:text-slate-100">{account.label}</p><p className="mt-1 truncate text-xs text-muted-foreground">{account.code}</p></div></div><BookOpen className="h-4 w-4 shrink-0 text-slate-400 transition group-hover:text-primary" /></div><div className="mt-5 flex items-end justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800"><span className="text-xs text-muted-foreground"><LocalizedText>{account.assetType ? 'Lifetime expense total' : 'Amount payable to vendor'}</LocalizedText></span><span className="text-base font-bold tabular-nums text-slate-950 dark:text-white">{formatCurrency(account.balance)}</span></div></button>)}</div>
}

function TrailerIcon({ className }: { className?: string }) {
  return <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6.5h13.5a2 2 0 0 1 2 2v7.25H3z" /><path d="M18.5 10h2l1.5 2.5v3.25h-3.5M5 15.75v2M15.5 15.75v2" /><circle cx="6.5" cy="18" r="1.5" /><circle cx="15.5" cy="18" r="1.5" /></svg>
}

function getInvoiceAssets(invoice: PurchaseInvoice) {
  return Array.from(new Set(invoice.lines.map((line) => line.truck?.licensePlate || (line.trailer?.number ? `Trailer ${line.trailer.number}` : '')).filter(Boolean)))
}

function getInvoiceLineAssetKey(line: InvoiceLine) {
  if (line.truck?.id) return `TRUCK:${line.truck.id}`
  if (line.trailer?.id) return `TRAILER:${line.trailer.id}`
  return ''
}

function SummaryRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex items-center justify-between gap-4 ${strong ? 'font-semibold' : ''}`}><span className="text-muted-foreground"><LocalizedText>{label}</LocalizedText></span><span className="tabular-nums">{value}</span></div>
}

function StatusBadge({ status }: { status: 'POSTED' | 'VOID' }) {
  return status === 'POSTED' ? <Badge className="bg-emerald-600 hover:bg-emerald-600"><LocalizedText>Posted</LocalizedText></Badge> : <Badge variant="destructive"><LocalizedText>Reversed</LocalizedText></Badge>
}

function EmptyState({ title, description, icon: Icon, action }: { title: string; description: string; icon: typeof FileText; action?: React.ReactNode }) {
  return <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed px-5 py-12 text-center"><div className="mb-3 rounded-2xl bg-muted p-3 text-muted-foreground"><Icon className="h-6 w-6" /></div><p className="font-semibold"><LocalizedText>{title}</LocalizedText></p><p className="mt-1 max-w-md text-sm text-muted-foreground"><LocalizedText>{description}</LocalizedText></p>{action && <div className="mt-4">{action}</div>}</div>
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
}
