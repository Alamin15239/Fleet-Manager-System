'use client'

import { useState, useEffect, useRef } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Bot, X, Send, Sparkles, ArrowRight, Loader2, MessageCircle } from 'lucide-react'
import { useAuth } from '@/contexts/auth-context'
import { useLanguage } from '@/contexts/language-context'

type Message = { role: 'user' | 'assistant'; content: string }
type Navigation = { label: string; href: string; reason: string } | null
type ProposedAction = { type: 'create_truck'; payload: { vin: string; make: string; model: string; year: number; licensePlate: string; currentMileage: number; driverName?: string; status: 'ACTIVE' | 'INACTIVE' | 'MAINTENANCE' } } | { type: 'create_oil_change'; payload: { licensePlate: string; datePerformed: string; currentMileage?: number; oilQuantityLiters?: number; oilChangeInterval?: number; partsCost: number; laborCost: number; serviceType: string; isOilChange: true; status: 'COMPLETED'; description?: string; driverName?: string; mechanicName?: string } } | { type: 'create_tire_event'; payload: { identifier: string; eventType: 'DAMAGE' | 'REMOVE' | 'REPAIR' | 'INSPECT' | 'DISPOSE'; reason: string; damageType?: string; repairable?: boolean; driverName?: string; odometerKm?: number; cost?: number; treadDepthMm?: number; pressurePsi?: number; condition?: 'NEW' | 'GOOD' | 'FAIR' | 'POOR' | 'UNSERVICEABLE'; notes?: string } } | { type: 'create_tire_vehicle_event'; payload: { identifier: string; eventType: 'INSTALL' | 'TRANSFER' | 'POSITION_CHANGE' | 'ISSUE'; vehicleType: 'truck' | 'trailer'; vehicleLabel: string; position?: string; reason?: string; driverName?: string; odometerKm?: number; cost?: number } } | { type: 'issue_spare_part'; payload: { itemIdentifier: string; licensePlate: string; quantity: number; driverName?: string; notes?: string } } | { type: 'create_job_card'; payload: { licensePlate: string; serviceDate: string; serviceType: string; reportedIssue?: string; driverName?: string; technicianName?: string; odometerKm?: number; priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT' }; existingOpenJobCard?: { jobNumber: string; status: string; serviceDate: string; serviceType: string } | null } | null

const suggestions = {
  en: ['How do I create a workshop job card?', 'How does tire lifecycle tracking work?', 'Where can I record an oil change?', 'What can Fleet Manager do?'],
  ar: ['كيف أنشئ بطاقة عمل للورشة؟', 'كيف يعمل تتبع دورة حياة الإطارات؟', 'أين أسجل تغيير الزيت؟', 'ما وظائف نظام إدارة الأسطول؟']
}

export function FleetAICopilot() {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [navigation, setNavigation] = useState<Navigation>(null)
  const [proposedAction, setProposedAction] = useState<ProposedAction>(null)
  const [actionBusy, setActionBusy] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)
  const pathname = usePathname()
  const router = useRouter()
  const { isAuthenticated } = useAuth()
  const { language } = useLanguage()
  const isArabic = language === 'ar'

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, loading, open])

  async function sendMessage(value = input) {
    const content = value.trim()
    if (!content || loading) return
    const next = [...messages, { role: 'user' as const, content }]
    setMessages(next)
    setInput('')
    setLoading(true)
    setNavigation(null)
    setProposedAction(null)
    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: next, page: pathname || '/', language })
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Assistant unavailable')
      setMessages([...next, { role: 'assistant', content: data.message }])
      setNavigation(data.navigation || null)
      setProposedAction(data.action || null)
    } catch (error) {
      setMessages([...next, { role: 'assistant', content: error instanceof Error ? error.message : 'Please try again.' }])
    } finally { setLoading(false) }
  }

  async function confirmAction() {
    if (!proposedAction || actionBusy) return
    setActionBusy(true)
    try {
      let response: Response
      if (proposedAction.type === 'create_truck') {
        response = await fetch('/api/trucks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(proposedAction.payload)
        })
      } else if (proposedAction.type === 'issue_spare_part') {
        const [inventoryLookup, truckLookup] = await Promise.all([
          fetch('/api/inventory'),
          fetch(`/api/trucks?search=${encodeURIComponent(proposedAction.payload.licensePlate)}&limit=100`)
        ])
        const [inventoryResult, truckResult] = await Promise.all([inventoryLookup.json(), truckLookup.json()])
        if (!inventoryLookup.ok) throw new Error(inventoryResult.error || 'Unable to load inventory')
        if (!truckLookup.ok) throw new Error(truckResult.error || 'Unable to find the truck')
        const itemMatches = (Array.isArray(inventoryResult.items) ? inventoryResult.items : []).filter((item: any) =>
          [item.name, item.partNumber].some(value => typeof value === 'string' && value.trim().toLocaleLowerCase() === proposedAction.payload.itemIdentifier.trim().toLocaleLowerCase())
        )
        const truckMatches = (Array.isArray(truckResult.data) ? truckResult.data : []).filter((truck: any) =>
          String(truck.licensePlate || '').trim().toLocaleLowerCase() === proposedAction.payload.licensePlate.trim().toLocaleLowerCase()
        )
        if (itemMatches.length !== 1) throw new Error(itemMatches.length ? 'More than one inventory item matches. Use its exact part number.' : 'No inventory item found with that exact name or part number.')
        if (truckMatches.length !== 1) throw new Error(truckMatches.length ? 'More than one truck has this plate. Resolve the duplicate first.' : 'No truck found with that exact license plate.')
        const available = Number(itemMatches[0].stockQty || 0)
        if (available < proposedAction.payload.quantity) throw new Error(`Insufficient stock. Available: ${available} ${itemMatches[0].unit || 'units'}.`)
        response = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: itemMatches[0].id,
            type: 'ISSUE',
            quantity: proposedAction.payload.quantity,
            transactionDate: new Date().toISOString(),
            vehicleType: 'truck',
            vehicleId: truckMatches[0].id,
            driverName: proposedAction.payload.driverName,
            notes: proposedAction.payload.notes || `AI-confirmed issue to truck ${truckMatches[0].licensePlate}`
          })
        })
      } else if (proposedAction.type === 'create_tire_vehicle_event') {
        const [tireLookup, vehicleLookup] = await Promise.all([
          fetch(`/api/tires?search=${encodeURIComponent(proposedAction.payload.identifier)}&limit=100`),
          fetch('/api/tires/lifecycle-vehicles')
        ])
        const [tireResult, vehicleResult] = await Promise.all([tireLookup.json(), vehicleLookup.json()])
        if (!tireLookup.ok) throw new Error(tireResult.error || 'Unable to find the tire')
        if (!vehicleLookup.ok) throw new Error(vehicleResult.error || 'Unable to load vehicle options')
        const tireMatches = (Array.isArray(tireResult.tires) ? tireResult.tires : []).filter((tire: any) =>
          [tire.serialNumber, tire.internalCode].some(value => typeof value === 'string' && value.trim().toLocaleLowerCase() === proposedAction.payload.identifier.trim().toLocaleLowerCase())
        )
        if (tireMatches.length !== 1) throw new Error(tireMatches.length ? 'More than one tire has this identifier. Use its unique TY code.' : 'No tire found with that exact serial number or TY code.')
        const vehicles = proposedAction.payload.vehicleType === 'truck' ? vehicleResult.trucks : vehicleResult.trailers
        const vehicleMatches = (Array.isArray(vehicles) ? vehicles : []).filter((vehicle: any) => String(vehicle.label || '').trim().toLocaleLowerCase() === proposedAction.payload.vehicleLabel.trim().toLocaleLowerCase())
        if (vehicleMatches.length !== 1) throw new Error(vehicleMatches.length ? 'More than one vehicle matches that label. Use the exact unique plate or trailer label.' : 'No vehicle found with that exact plate or trailer label.')
        response = await fetch('/api/tires/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...proposedAction.payload, tireId: tireMatches[0].id, vehicleId: vehicleMatches[0].id })
        })
      } else if (proposedAction.type === 'create_tire_event') {
        const lookup = await fetch(`/api/tires?search=${encodeURIComponent(proposedAction.payload.identifier)}&limit=100`)
        const lookupResult = await lookup.json()
        if (!lookup.ok) throw new Error(lookupResult.error || 'Unable to find the tire')
        const matches = (Array.isArray(lookupResult.tires) ? lookupResult.tires : []).filter((tire: any) =>
          [tire.serialNumber, tire.internalCode].some(value => typeof value === 'string' && value.trim().toLocaleLowerCase() === proposedAction.payload.identifier.trim().toLocaleLowerCase())
        )
        if (matches.length !== 1) throw new Error(matches.length ? 'More than one tire has this identifier. Use its unique TY code.' : 'No tire found with that exact serial number or TY code.')
        response = await fetch('/api/tires/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...proposedAction.payload, tireId: matches[0].id })
        })
      } else {
        const lookup = await fetch(`/api/trucks?search=${encodeURIComponent(proposedAction.payload.licensePlate)}&limit=100`)
        const lookupResult = await lookup.json()
        if (!lookup.ok) throw new Error(lookupResult.error || 'Unable to find the selected truck')
        const matches = (Array.isArray(lookupResult.data) ? lookupResult.data : []).filter((truck: any) => String(truck.licensePlate || '').trim().toLocaleLowerCase() === proposedAction.payload.licensePlate.trim().toLocaleLowerCase())
        if (matches.length !== 1) throw new Error(matches.length ? 'More than one truck has this plate. Please resolve the duplicate plate first.' : 'No truck found with that exact license plate. Check the plate and try again.')
        if (proposedAction.type === 'create_oil_change') {
          response = await fetch('/api/maintenance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...proposedAction.payload, truckId: matches[0].id, vehiclePlateNumber: matches[0].licensePlate })
          })
        } else {
          response = await fetch('/api/job-cards', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              truckId: matches[0].id,
              serviceDate: proposedAction.payload.serviceDate,
              serviceType: proposedAction.payload.serviceType,
              reportedIssue: proposedAction.payload.reportedIssue,
              driverName: proposedAction.payload.driverName,
              technicianName: proposedAction.payload.technicianName,
              odometerKm: proposedAction.payload.odometerKm,
              priority: proposedAction.payload.priority,
              items: [{ type: 'SERVICE', description: proposedAction.payload.serviceType, quantity: 1, remarks: proposedAction.payload.reportedIssue || '' }]
            })
          })
        }
      }
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'The requested operation failed')
      const successMessage = proposedAction.type === 'create_truck'
        ? (isArabic ? 'تم تسجيل الشاحنة بنجاح.' : 'Truck registered successfully.')
        : proposedAction.type === 'create_tire_event' || proposedAction.type === 'create_tire_vehicle_event'
          ? (isArabic ? 'تم تسجيل حدث دورة حياة الإطار بنجاح.' : 'Tire lifecycle event recorded successfully.')
          : proposedAction.type === 'issue_spare_part'
          ? (isArabic ? 'تم صرف قطعة الغيار وربطها ببطاقة العمل.' : 'Spare part issued and linked to the workshop job card.')
          : proposedAction.type === 'create_oil_change'
          ? (isArabic ? 'تم تسجيل تغيير الزيت وربطه ببطاقة العمل المفتوحة أو بطاقة جديدة.' : 'Oil change recorded and linked to the existing open job card, or a new one if none was open.')
          : (result.reusedExisting
          ? (isArabic ? 'تمت إضافة الخدمة إلى بطاقة العمل المفتوحة الحالية.' : 'Service added to the vehicle’s existing open job card.')
          : (isArabic ? 'تم إنشاء بطاقة العمل بنجاح.' : 'Workshop job card created successfully.'))
      setProposedAction(null)
      setMessages(current => [...current, { role: 'assistant', content: successMessage }])
    } catch (error) {
      setMessages(current => [...current, { role: 'assistant', content: error instanceof Error ? error.message : 'Unable to complete the operation.' }])
    } finally { setActionBusy(false) }
  }

  return (
    <>
      {open && (
        <section dir={isArabic ? 'rtl' : 'ltr'} aria-label="Fleet Manager AI assistant" className="fixed bottom-24 right-4 z-[90] flex h-[min(680px,calc(100dvh-8rem))] w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl sm:right-6">
          <header className="flex items-center justify-between border-b bg-primary px-4 py-3 text-primary-foreground">
            <div className="flex items-center gap-3">
              <span className="rounded-xl bg-white/15 p-2"><Bot className="h-5 w-5" /></span>
              <div><div className="font-semibold">Fleet Manager AI</div><div className="text-xs opacity-80">{isAuthenticated ? (isArabic ? 'مساعدك داخل النظام' : 'Your in-app assistant') : (isArabic ? 'مساعد المنتج' : 'Product guide')}</div></div>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close assistant" className="rounded-lg p-2 hover:bg-white/15"><X className="h-5 w-5" /></button>
          </header>
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.length === 0 && (
              <div className="space-y-4">
                <div className="rounded-xl bg-muted p-4">
                  <Sparkles className="mb-2 h-5 w-5 text-primary" />
                  <p className="font-semibold">{isArabic ? 'مرحباً! كيف يمكنني مساعدتك؟' : 'Hello! How can I help you?'}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{isArabic ? 'اسألني عن أي ميزة أو إجراء في إدارة الأسطول.' : 'Ask me about any Fleet Manager feature or workflow.'}</p>
                </div>
                <div className="space-y-2">
                  {suggestions[isArabic ? 'ar' : 'en'].map(item => <button key={item} onClick={() => sendMessage(item)} className="flex w-full items-center justify-between rounded-lg border p-3 text-left text-sm hover:bg-muted"><span>{item}</span><ArrowRight className="h-4 w-4 shrink-0 opacity-60" /></button>)}
                </div>
              </div>
            )}
            {messages.map((message, index) => <div key={index} className={message.role === 'user' ? 'ml-8 rounded-2xl rounded-br-sm bg-primary p-3 text-sm text-primary-foreground' : 'mr-5 whitespace-pre-wrap rounded-2xl rounded-bl-sm bg-muted p-3 text-sm'}>{message.content}</div>)}
            {proposedAction && <div className="space-y-3 rounded-xl border border-primary/30 p-3">
              <div className="font-semibold">{proposedAction.type === 'create_truck' ? (isArabic ? 'مراجعة تسجيل الشاحنة' : 'Review truck registration') : proposedAction.type === 'create_oil_change' ? (isArabic ? 'مراجعة تغيير الزيت' : 'Review oil change') : proposedAction.type === 'issue_spare_part' ? (isArabic ? 'مراجعة صرف قطعة غيار' : 'Review spare-part issue') : proposedAction.type === 'create_tire_event' || proposedAction.type === 'create_tire_vehicle_event' ? (isArabic ? 'مراجعة حدث الإطار' : 'Review tire event') : (isArabic ? (proposedAction.existingOpenJobCard ? 'مراجعة إضافة إلى بطاقة العمل الحالية' : 'مراجعة إنشاء بطاقة عمل') : (proposedAction.existingOpenJobCard ? 'Review addition to existing job card' : 'Review workshop job card creation'))}</div>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                {Object.entries(proposedAction.payload).map(([key, value]) => <div key={key} className="rounded-lg bg-muted p-2"><dt className="text-muted-foreground">{key}</dt><dd className="break-words font-medium">{String(value)}</dd></div>)}
              </dl>
              {proposedAction.type === 'create_job_card' && proposedAction.existingOpenJobCard && <p className="rounded-lg bg-muted p-2 text-xs">{isArabic ? `سيتم ربط الخدمة ببطاقة العمل المفتوحة ${proposedAction.existingOpenJobCard.jobNumber} (${proposedAction.existingOpenJobCard.status}) بدلاً من إنشاء بطاقة مكررة.` : `This service will be added to existing open job card ${proposedAction.existingOpenJobCard.jobNumber} (${proposedAction.existingOpenJobCard.status}); no duplicate card will be created.`}</p>}
              <p className="text-xs text-muted-foreground">{isArabic ? 'لن يتم حفظ أي شيء حتى تؤكد.' : 'Nothing is saved until you confirm. Your existing permissions will be checked again.'}</p>
              <div className="flex gap-2">
                <button onClick={() => setProposedAction(null)} disabled={actionBusy} className="flex-1 rounded-lg border px-3 py-2 text-sm">{isArabic ? 'إلغاء' : 'Cancel'}</button>
                <button onClick={() => void confirmAction()} disabled={actionBusy} className="flex-1 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{actionBusy ? (isArabic ? 'جارٍ الحفظ...' : 'Saving...') : proposedAction.type === 'create_job_card' ? (proposedAction.existingOpenJobCard ? (isArabic ? 'تأكيد تحديث بطاقة العمل' : 'Confirm job card update') : (isArabic ? 'تأكيد إنشاء بطاقة العمل' : 'Confirm job card creation')) : (isArabic ? 'تأكيد العملية' : 'Confirm operation')}</button>
              </div>
            </div>}
            {navigation && <div className="rounded-xl border p-3"><p className="mb-2 text-xs text-muted-foreground">{navigation.reason}</p><button onClick={() => { router.push(navigation!.href); setOpen(false) }} className="flex w-full items-center justify-between rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">{isArabic ? 'فتح الصفحة' : 'Open page'}<ArrowRight className="h-4 w-4" /></button></div>}
            {loading && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{isArabic ? 'يفكر...' : 'Thinking...'}</div>}
            <div ref={endRef} />
          </div>
          <form onSubmit={event => { event.preventDefault(); void sendMessage() }} className="flex items-center gap-2 border-t p-3">
            <input value={input} onChange={event => setInput(event.target.value)} placeholder={isArabic ? 'اكتب سؤالك...' : 'Ask Fleet Manager AI...'} aria-label="Message" className="h-11 min-w-0 flex-1 rounded-xl border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary" />
            <button type="submit" disabled={!input.trim() || loading} aria-label="Send message" className="rounded-xl bg-primary p-3 text-primary-foreground disabled:opacity-50"><Send className="h-4 w-4" /></button>
          </form>
          <p className="px-3 pb-2 text-center text-[10px] text-muted-foreground">{isArabic ? 'قد يخطئ الذكاء الاصطناعي. أكّد التغييرات بنفسك. قد تُعالج بيانات الأسطول ذات الصلة عبر مزود الذكاء الاصطناعي.' : 'AI can make mistakes. Confirm changes yourself. Relevant fleet details may be processed by the AI provider to answer you.'}</p>
        </section>
      )}
      <button onClick={() => setOpen(value => !value)} aria-label="Open Fleet Manager AI" className="fixed bottom-5 right-5 z-[90] flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xl transition-transform hover:scale-105">
        {open ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
      </button>
    </>
  )
}
