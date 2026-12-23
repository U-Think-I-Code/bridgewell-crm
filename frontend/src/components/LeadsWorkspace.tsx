'use client'
import { useState, useEffect, useMemo, useTransition, useCallback, useRef, Suspense } from 'react'
import { formatDualTime } from '@/lib/timezoneHelper'
import { supabase } from '@/lib/supabase'
import { Plus, Search, Filter, LayoutList, Kanban, Users, ArrowRight, Upload, Download, FileSpreadsheet, ChevronDown, Flame, SunMedium, Snowflake, Phone, PhoneCall, PhoneOff, XCircle, PhoneForwarded, ArrowLeftRight, GraduationCap, Globe, Calendar, Check, CheckSquare, Trash2, Sparkles, Layers, Clock, AlertTriangle, Briefcase } from 'lucide-react'
import { formatLastCall } from '@/lib/lastCallHelper'
import { formatAssignedDate } from '@/lib/assignedDateHelper'
import { exportLeadsToFile, ExportFormat } from '@/lib/exportLeadsHelper'
import { openCallHippoDialer, getCallHippoDialerUrl, copyPhoneToClipboard, CallHippoLine } from '@/lib/callhippo'
import { cleanPhoneE164 } from '@/lib/phoneHelper'
import { useCallHippoLine } from '@/lib/dialer'
import { formatCountryBadge, matchesCountryFilter, matchesProgrammeFilter, getLeadEffectiveCountry, getCountryFlag } from '@/lib/countryHelper'
import { getLeadServiceType, getServiceBadgeInfo, detectSapSubProgram, SAP_SUB_PROGRAMS, ServiceTrack } from '@/lib/leadTypeHelper'
import AddLeadModal from '@/components/AddLeadModal'
import CSVImportModal from '@/components/CSVImportModal'
import Link from 'next/link'
import { useAuth } from '@/components/AuthWrapper'
import { useSearchParams, useRouter } from 'next/navigation'
import { canManageLeads, isCounselor, isTeamLeader, isManager, parseUserTeamMeta, getAssignableCounselors } from '@/lib/teamHelper'
import { notifyLeadAssigned } from '@/lib/notifications'

const DEFAULT_STAGES = [
  'New', 'Call back', 'Not connected', 'Not Connected 1', 'Not Connected 2', 'Not Connected 3', 'Connected', 'Qualified',
  'Counselling done', 'Documents in progress', 'Application submitted',
  'Offer received', 'Enrolled', 'Future prospect', 'Not reachable', 'Not interested', 'Lost', 'Junk/duplicate'
]

const getStageEmoji = (s: string) => {
  switch (s) {
    case 'New': return '✨'
    case 'Ringing': return '🔔'
    case 'Call back': return '📞'
    case 'Not connected':
    case 'Not Connected 1':
    case 'Not Connected 2':
    case 'Not Connected 3':
    case 'Connect 1':
    case 'Connect 2':
    case 'Connect 3': return '📵'
    case 'Connected':
    case 'Connected 1':
    case 'Connected 2':
    case 'Connected 3': return '🟢'
    case 'Qualified': return '🎯'
    case 'Counselling done': return '🗣️'
    case 'Documents in progress': return '📁'
    case 'Application submitted': return '📝'
    case 'Offer received': return '🎉'
    case 'Enrolled': return '🎓'
    case 'Future prospect': return '🔮'
    case 'Not reachable': return '🚫'
    case 'Not interested': return '✖️'
    case 'Lost': return '📉'
    case 'Junk/duplicate': return '🗑️'
    default: return '🏷️'
  }
}

function LeadsContent({ mode = 'standard' }: { mode?: 'standard' | 'sap' }) {
  const isSapMode = mode === 'sap'
  const basePath = isSapMode ? '/sap-leads' : '/leads'
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [leads, setLeads] = useState<any[]>([])
  const [counselors, setCounselors] = useState<any[]>([])
  const [stages, setStages] = useState<string[]>([])
  const [showModal, setShowModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<'list'|'kanban'>('list')
  const [reassigningId, setReassigningId] = useState<string | null>(null)
  const [selectedLeadIds, setSelectedLeadIds] = useState<string[]>([])
  const [bulkTargetCounselor, setBulkTargetCounselor] = useState<string>('')
  const [bulkProcessing, setBulkProcessing] = useState(false)
  const [showCustomSelectPopover, setShowCustomSelectPopover] = useState<'toolbar' | 'table' | null>(null)
  const [customSelectInput, setCustomSelectInput] = useState<string>('')
  const [lineConfig] = useCallHippoLine()
  const [updatingStageId, setUpdatingStageId] = useState<string | null>(null)
  const [showExportMenu, setShowExportMenu] = useState(false)
  const [exportToast, setExportToast] = useState<string | null>(null)
  const exportMenuRef = useRef<HTMLDivElement>(null)
  const { user } = useAuth()
  const searchParams = useSearchParams()
  const searchQuery = searchParams?.get('search') || ''
  const initialPriority = searchParams?.get('priority') || 'ALL'
  const counselorParam = searchParams?.get('counselor') || ''
  const tabParam = searchParams?.get('tab')
  const countryParam = searchParams?.get('country') || 'ALL'
  const programmeParam = searchParams?.get('programme') || 'ALL'
  const dateParam = searchParams?.get('date') || 'ALL'
  const outcomeParam = searchParams?.get('outcome') || 'ALL'
  const stageParam = searchParams?.get('stage') || 'ALL'
  const serviceParam = (searchParams?.get('service') as ServiceTrack) || 'all'

  const LEADS_FILTERS_STORAGE_KEY = isSapMode ? 'bridgewell_sap_leads_filters_v1' : 'bridgewell_leads_filters_v2'

  // Tab State: 'active' (Default: excludes Enrolled & Junk) | 'enrolled' (Only Enrolled) | 'junk' (Only Junk) | 'all' (Master)
  const [activeTab, setActiveTab] = useState<'active' | 'enrolled' | 'junk' | 'all'>(
    tabParam === 'enrolled' ? 'enrolled' : tabParam === 'junk' ? 'junk' : tabParam === 'all' ? 'all' : 'active'
  )

  // Counselor Filter State: 'ALL' | 'UNASSIGNED' | 'MY_POOL' | counselor_id
  const [selectedCounselor, setSelectedCounselor] = useState<string>(counselorParam || 'ALL')

  // Priority Filter State: 'ALL' | 'Hot' | 'Warm' | 'Cold' | 'UNSET'
  const [selectedPriority, setSelectedPriority] = useState<string>(initialPriority)

  // Call Outcome Filter State: 'ALL' | 'Connected' | 'No Answer' | 'Busy' | 'Wrong Num' | 'UNSET'
  const [selectedOutcome, setSelectedOutcome] = useState<string>(outcomeParam)

  // Pipeline Stage Filter State: 'ALL' | 'New' | 'Ringing' | 'Call back' | etc.
  const [selectedStage, setSelectedStage] = useState<string>(stageParam)

  // Country / Ad Target Filter State: 'ALL' | 'USA' | 'UK' | 'Canada' | 'Australia' | etc.
  const [selectedCountry, setSelectedCountry] = useState<string>(countryParam)

  // Programme / Degree Level Filter State: 'ALL' | 'Master' | 'Bachelor' | 'Doctorate'
  const [selectedProgramme, setSelectedProgramme] = useState<string>(programmeParam)

  // Date Filter State: 'ALL' | 'today' | 'yesterday' | 'last7' | 'last30' | 'this_month' | 'custom'
  const [selectedDatePreset, setSelectedDatePreset] = useState<string>(dateParam)
  const [customStartDate, setCustomStartDate] = useState<string>('')
  const [customEndDate, setCustomEndDate] = useState<string>('')

  // Progressive display limit to render table in < 16ms while maintaining instant interactivity
  const [displayLimit, setDisplayLimit] = useState<number>(100)

  // Service Stream Track: 'all' | 'study_abroad' | 'visa_process' | 'sap_program'
  const [serviceTrack, setServiceTrack] = useState<ServiceTrack>(
    isSapMode ? 'sap_program' : (serviceParam === 'visa_process' || serviceParam === 'study_abroad' ? serviceParam : 'all')
  )

  // 1. On Initial Mount: Restore saved filters from sessionStorage if URL has no explicit query params
  const hasHydratedRef = useRef(false)
  useEffect(() => {
    if (typeof window === 'undefined' || hasHydratedRef.current) return
    hasHydratedRef.current = true

    try {
      const savedStr = sessionStorage.getItem(LEADS_FILTERS_STORAGE_KEY)
      if (!savedStr) return
      const saved = JSON.parse(savedStr)
      const currentUrl = new URL(window.location.href)
      const params = currentUrl.searchParams

      // If URL does NOT have this explicit param, restore it from sessionStorage
      if (!params.get('tab') && saved.activeTab && saved.activeTab !== 'active') {
        setActiveTab(saved.activeTab)
      }
      if (!params.get('counselor') && saved.selectedCounselor && saved.selectedCounselor !== 'ALL') {
        setSelectedCounselor(saved.selectedCounselor)
      }
      if (!params.get('priority') && saved.selectedPriority && saved.selectedPriority !== 'ALL') {
        setSelectedPriority(saved.selectedPriority)
      }
      if (!params.get('outcome') && saved.selectedOutcome && saved.selectedOutcome !== 'ALL') {
        setSelectedOutcome(saved.selectedOutcome)
      }
      if (!params.get('stage') && saved.selectedStage && saved.selectedStage !== 'ALL') {
        setSelectedStage(saved.selectedStage)
      }
      if (!params.get('country') && saved.selectedCountry && saved.selectedCountry !== 'ALL') {
        setSelectedCountry(saved.selectedCountry)
      }
      if (!params.get('programme') && saved.selectedProgramme && saved.selectedProgramme !== 'ALL') {
        setSelectedProgramme(saved.selectedProgramme)
      }
      if (!params.get('date') && saved.selectedDatePreset && saved.selectedDatePreset !== 'ALL') {
        setSelectedDatePreset(saved.selectedDatePreset)
      }
      if (saved.customStartDate) setCustomStartDate(saved.customStartDate)
      if (saved.customEndDate) setCustomEndDate(saved.customEndDate)
      if (!params.get('service') && saved.serviceTrack && saved.serviceTrack !== 'all') {
        setServiceTrack(saved.serviceTrack)
      }
      if (saved.view && (saved.view === 'list' || saved.view === 'kanban')) {
        setView(saved.view)
      }
    } catch {}
  }, [])

  // 2. Persist active filter state to sessionStorage whenever any filter changes
  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const stateToSave = {
        activeTab,
        selectedCounselor,
        selectedPriority,
        selectedOutcome,
        selectedStage,
        selectedCountry,
        selectedProgramme,
        selectedDatePreset,
        customStartDate,
        customEndDate,
        serviceTrack,
        view,
      }
      sessionStorage.setItem(LEADS_FILTERS_STORAGE_KEY, JSON.stringify(stateToSave))
    } catch {}
  }, [
    activeTab,
    selectedCounselor,
    selectedPriority,
    selectedOutcome,
    selectedStage,
    selectedCountry,
    selectedProgramme,
    selectedDatePreset,
    customStartDate,
    customEndDate,
    serviceTrack,
    view,
  ])

  // 3. Keep browser URL query string synchronized so back/forward button preserves the exact filters
  useEffect(() => {
    if (typeof window === 'undefined') return
    const currentParams = new URLSearchParams(window.location.search)
    let changed = false

    const syncParam = (paramName: string, val: string | null | undefined, defaultVal: string) => {
      if (val && val !== defaultVal) {
        if (currentParams.get(paramName) !== val) {
          currentParams.set(paramName, val)
          changed = true
        }
      } else {
        if (currentParams.has(paramName)) {
          currentParams.delete(paramName)
          changed = true
        }
      }
    }

    syncParam('tab', activeTab, 'active')
    syncParam('counselor', selectedCounselor, 'ALL')
    syncParam('priority', selectedPriority, 'ALL')
    syncParam('outcome', selectedOutcome, 'ALL')
    syncParam('stage', selectedStage, 'ALL')
    syncParam('country', selectedCountry, 'ALL')
    syncParam('programme', selectedProgramme, 'ALL')
    syncParam('date', selectedDatePreset, 'ALL')
    syncParam('service', serviceTrack, 'all')

    if (changed) {
      const q = currentParams.toString() ? `?${currentParams.toString()}` : ''
      router.replace(`${basePath}${q}`, { scroll: false })
    }
  }, [
    activeTab,
    selectedCounselor,
    selectedPriority,
    selectedOutcome,
    selectedStage,
    selectedCountry,
    selectedProgramme,
    selectedDatePreset,
    serviceTrack,
    router
  ])

  const handleTabChange = (t: 'active' | 'enrolled' | 'junk' | 'all') => {
    startTransition(() => {
      setActiveTab(t)
      if (t === 'active' && (selectedStage === 'Enrolled' || selectedStage === 'Junk/duplicate')) {
        setSelectedStage('ALL')
      } else if (t === 'enrolled' && selectedStage !== 'Enrolled') {
        setSelectedStage('ALL')
      } else if (t === 'junk' && selectedStage !== 'Junk/duplicate') {
        setSelectedStage('ALL')
      }
      setDisplayLimit(100)
    })
  }
  
  const handleCounselorFilterChange = (counselorId: string) => {
    startTransition(() => {
      setSelectedCounselor(counselorId)
      setDisplayLimit(100)
    })
  }

  const fetchStages = async () => {
    const { data } = await supabase.from('stages').select('name').order('stage_order', { ascending: true })
    if (data) setStages(data.map(s => s.name))
  }

  const fetchCounselors = async () => {
    const { data } = await supabase
      .from('users')
      .select('id, name, email, role, languages, active')
      .order('name', { ascending: true })
    if (data) setCounselors(data)
  }

  const fetchLeads = async () => {
    if (!user) return
    setLoading(true)

    let teamMemberIds: string[] | null = null
    if (isTeamLeader(user)) {
      const meta = parseUserTeamMeta(user?.languages)
      const memberSet = new Set<string>(meta.member_ids || [])
      // Include counselors who have team_leader_id set to user.id
      const { data: allUsers } = await supabase.from('users').select('id, languages')
      ;(allUsers || []).forEach(u => {
        const uMeta = parseUserTeamMeta(u.languages)
        if (uMeta.team_leader_id === user.id) {
          memberSet.add(u.id)
        }
      })
      memberSet.add(user.id)
      teamMemberIds = Array.from(memberSet)
    }

    const sanitizedSearch = searchQuery
      ? searchQuery.replace(/[,()."']/g, '').trim()
      : ''

    // Paginate cleanly beyond Supabase's 1000-row single-response cap so all leads load & export accurately
    const pageSize = 1000
    const maxPages = 10
    const allRows: any[] = []

    for (let page = 0; page < maxPages; page++) {
      const from = page * pageSize
      const to = from + pageSize - 1

      let query = supabase
        .from('leads')
        .select('id, name, email, phone, country, source, stage, owner_id, next_follow_up, priority, created_at, course, programme_level, last_call_outcome, attempts, metadata, owner:owner_id(name)')
        .order('created_at', { ascending: false })
        .range(from, to)

      if (isCounselor(user)) {
        query = query.eq('owner_id', user.id)
      } else if (teamMemberIds) {
        query = query.in('owner_id', teamMemberIds)
      }

      if (sanitizedSearch) {
        // Security: Strip commas, parens, quotes to prevent PostgREST filter injection
        query = query.or(`name.ilike.%${sanitizedSearch}%,email.ilike.%${sanitizedSearch}%,phone.ilike.%${sanitizedSearch}%`)
      }

      const { data, error } = await query
      if (error) {
        console.error('Supabase Error:', error)
        break
      }

      if (data && data.length > 0) {
        allRows.push(...data)
      }

      if (!data || data.length < pageSize) {
        break
      }
    }

    setLeads(allRows)
    setLoading(false)
  }

  const handleCallFromLeadRow = (
    e: React.MouseEvent,
    leadItem: any,
    cleanDestPhone: string,
    targetLine?: CallHippoLine
  ) => {
    if (e) {
      if ('preventDefault' in e && typeof e.preventDefault === 'function') e.preventDefault()
      if ('stopPropagation' in e && typeof e.stopPropagation === 'function') e.stopPropagation()
    }
    openCallHippoDialer(cleanDestPhone, e, {
      name: leadItem.name,
      leadId: leadItem.id,
      country: leadItem.country,
      line: targetLine || lineConfig.activeLine
    })
    // Navigate immediately to the lead's profile page so counselor is directly in the notes area!
    router.push(`/leads/${leadItem.id}`)
  }

  useEffect(() => {
    if (user) {
      fetchLeads()
      fetchStages()
      fetchCounselors()

      // Realtime channel for live updates across counselors and admins
      const channel = supabase
        .channel('leads-realtime')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'leads' }, () => {
          fetchLeads()
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'stages' }, () => {
          fetchStages()
          fetchLeads()
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'assignments' }, () => {
          fetchLeads()
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'users' }, () => {
          fetchCounselors()
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'activities' }, () => {
          fetchLeads()
        })
        .subscribe()

      return () => {
        supabase.removeChannel(channel)
      }
    }
  }, [user, searchQuery])

  // Counselors that current user is allowed to assign/reassign leads to
  const assignableCounselors = useMemo(() => {
    return getAssignableCounselors(user, counselors, true)
  }, [user, counselors])

  // Precompute lead counts per counselor in a single O(N) pass for instant O(1) lookup
  const leadCountsByCounselor = useMemo(() => {
    const counts: Record<string, number> = {}
    let unassigned = 0
    for (let i = 0; i < leads.length; i++) {
      const oId = leads[i].owner_id
      if (!oId) unassigned++
      else counts[oId] = (counts[oId] || 0) + 1
    }
    return { counts, unassigned }
  }, [leads])

  // Pre-render counselor option lists once so rows don't repeat array allocations
  const counselorSelectOptions = useMemo(() => {
    return assignableCounselors
      .filter(c => !isTeamLeader(user) || c.id !== user?.id)
      .map(c => (
        <option key={c.id} value={c.id}>
          👤 {c.name}
        </option>
      ))
  }, [assignableCounselors, user?.id])

  // Pre-render counselor bulk assignment dropdown options
  const counselorBulkOptions = useMemo(() => {
    return assignableCounselors
      .filter(c => !isTeamLeader(user) || c.id !== user?.id)
      .map(c => {
        const count = leadCountsByCounselor.counts[c.id] || 0
        return (
          <option key={c.id} value={c.id}>
            👤 {c.name} ({count} leads)
          </option>
        )
      })
  }, [assignableCounselors, user?.id, leadCountsByCounselor])

  // Inline lead reassignment handler
  const handleReassignLead = async (leadId: string, newOwnerId: string) => {
    const targetOwnerId = newOwnerId || null
    const targetLead = leads.find(l => l.id === leadId)
    if (targetLead?.owner_id === targetOwnerId) return

    const targetCounselor = counselors.find(c => c.id === targetOwnerId)
    const targetName = targetCounselor ? targetCounselor.name : targetOwnerId === user?.id ? (user?.name || 'My Pool') : 'Unassigned'

    setReassigningId(leadId)

    const isJunkRevival = targetLead?.stage === 'Junk/duplicate'
    const nowIso = new Date().toISOString()
    // Whenever reassigned to a new counselor (due to not connected, ringing, or any reason), stage resets to New so it appears in new counselor's New Leads
    const newStage = 'New'

    // Optimistic UI update
    setLeads(prev => prev.map(l => {
      if (l.id === leadId) {
        return {
          ...l,
          owner_id: targetOwnerId,
          stage: newStage,
          last_call_outcome: null,
          attempts: 0,
          next_follow_up: null,
          owner: targetOwnerId ? { name: targetName } : null,
          metadata: {
            ...(l.metadata || {}),
            assigned_at: targetOwnerId ? nowIso : null,
            assigned_by: user?.name || 'Leader'
          }
        }
      }
      return l
    }))

    try {
      // 1. Update lead in DB (resets stage to 'New', resets last_call_outcome and attempts, stamps assigned_at, while preserving all existing notes)
      const updatePayload: any = { 
        owner_id: targetOwnerId,
        stage: newStage,
        last_call_outcome: null,
        attempts: 0,
        next_follow_up: null,
        metadata: {
          ...(targetLead?.metadata || {}),
          assigned_at: targetOwnerId ? nowIso : null,
          assigned_by: user?.name || 'Leader'
        }
      }

      const { error } = await supabase
        .from('leads')
        .update(updatePayload)
        .eq('id', leadId)

      if (error) throw error

      // 2. Insert activity log
      await supabase.from('activities').insert([{
        lead: leadId,
        user_id: user?.id,
        type: isJunkRevival ? 'lead_revived' : 'reassigned',
        text: isJunkRevival
          ? `Lead revived from Junk/duplicate and reassigned to ${targetName} by ${user?.name || 'Leader'}. Stage reset to New.`
          : `Lead reassigned to ${targetName} by ${user?.name || 'Leader'}. Stage reset to New.`
      }])

      // 3. Insert assignment history record
      if (targetOwnerId) {
        await supabase.from('assignments').insert([{
          lead_id: leadId,
          from_user: targetLead?.owner_id || null,
          to_user: targetOwnerId,
          assigned_by: user?.id,
          reason: isTeamLeader(user) ? 'Team Leader Reassignment' : 'Manager Reassignment',
          time: new Date().toISOString()
        }])

        // 4. Send notification
        await notifyLeadAssigned({
          recipientId: targetOwnerId,
          leadId,
          leadName: targetLead?.name || 'Student Lead',
          senderName: user?.name || 'Team Leader'
        })
      }
    } catch (err: any) {
      console.error('Failed to reassign lead:', err)
      alert(err?.message || 'Failed to reassign lead. Please try again.')
      fetchLeads()
    } finally {
      setReassigningId(null)
    }
  }

  // Bulk Selection Handlers
  const toggleSelectLead = (leadId: string) => {
    setSelectedLeadIds(prev =>
      prev.includes(leadId) ? prev.filter(id => id !== leadId) : [...prev, leadId]
    )
  }

  const toggleSelectAllLeads = () => {
    const filteredIds = filteredLeads.map(l => l.id)
    const isAll = filteredIds.length > 0 && filteredIds.every(id => selectedLeadIds.includes(id))
    if (isAll) {
      setSelectedLeadIds(prev => prev.filter(id => !filteredIds.includes(id)))
    } else {
      setSelectedLeadIds(prev => Array.from(new Set([...prev, ...filteredIds])))
    }
  }

  /**
   * Select the top-N leads from the current filtered list (from the top of the list as displayed).
   * Replaces current selection with the first N leads.
   */
  const selectTopN = (n: number) => {
    if (n <= 0 || filteredLeads.length === 0) return
    const topIds = filteredLeads.slice(0, n).map(l => l.id)
    setSelectedLeadIds(topIds)
    setShowCustomSelectPopover(null)
    setCustomSelectInput('')
  }

  const handleBulkReassignLeads = async (customIds?: string[]) => {
    const idsToReassign = customIds && customIds.length > 0 ? customIds : selectedLeadIds
    if (idsToReassign.length === 0) {
      alert('Please select at least one lead using the checkboxes or "Select All".')
      return
    }
    if (!bulkTargetCounselor) {
      alert('Please select a counselor from the dropdown to assign the leads to.')
      return
    }

    const targetOwnerId = bulkTargetCounselor === 'unassigned' ? null : bulkTargetCounselor
    const targetCounselor = counselors.find(c => c.id === targetOwnerId)
    const targetName = targetOwnerId === user?.id ? (user?.name || 'My Pool') : targetCounselor ? targetCounselor.name : 'Unassigned'

    if (!confirm(`Reassign all ${idsToReassign.length} selected leads to ${targetName}?`)) return

    setBulkProcessing(true)

    const nowIso = new Date().toISOString()

    // Optimistic UI update
    setLeads(prev => prev.map(l => {
      if (idsToReassign.includes(l.id)) {
        return {
          ...l,
          owner_id: targetOwnerId,
          stage: 'New',
          last_call_outcome: null,
          attempts: 0,
          next_follow_up: null,
          owner: targetOwnerId ? { name: targetName } : null,
          metadata: {
            ...(l.metadata || {}),
            assigned_at: targetOwnerId ? nowIso : null,
            assigned_by: user?.name || 'Leader'
          }
        }
      }
      return l
    }))

    try {
      // 1. Reassign leads in DB: stage resets to 'New', attempts to 0, last_call_outcome to null, stamps assigned_at
      // Existing notes remain completely preserved!
      for (const leadId of idsToReassign) {
        const currentLead = leads.find(l => l.id === leadId)
        await supabase
          .from('leads')
          .update({ 
            owner_id: targetOwnerId,
            stage: 'New',
            last_call_outcome: null,
            attempts: 0,
            next_follow_up: null,
            metadata: {
              ...(currentLead?.metadata || {}),
              assigned_at: targetOwnerId ? nowIso : null,
              assigned_by: user?.name || 'Leader'
            }
          })
          .eq('id', leadId)
      }

      // 2. Audit entries for assignments and activities
      const assignmentInserts = idsToReassign.map(leadId => {
        const lead = leads.find(l => l.id === leadId)
        return {
          lead_id: leadId,
          from_user: lead?.owner_id || null,
          to_user: targetOwnerId,
          assigned_by: user?.id,
          reason: isTeamLeader(user) ? 'Bulk Team Leader Reassignment' : 'Bulk Manager Reassignment',
          time: new Date().toISOString()
        }
      })
      await supabase.from('assignments').insert(assignmentInserts)

      const activityInserts = idsToReassign.map(leadId => {
        const l = leads.find(lead => lead.id === leadId)
        const isJunkRevival = l?.stage === 'Junk/duplicate'
        return {
          lead: leadId,
          user_id: user?.id,
          type: isJunkRevival ? 'lead_revived' : 'reassigned',
          text: isJunkRevival
            ? `Lead revived from Junk/duplicate and reassigned to ${targetName} by ${user?.name || 'Leader'}. Stage reset to New.`
            : `Bulk reassigned to ${targetName} by ${user?.name || 'Leader'}. Stage reset to New.`
        }
      })
      await supabase.from('activities').insert(activityInserts)

      // 3. Notification to the assigned counselor
      if (targetOwnerId && targetOwnerId !== user?.id) {
        notifyLeadAssigned({
          recipientId: targetOwnerId,
          leadId: idsToReassign[0],
          leadName: `${idsToReassign.length} Leads`,
          senderName: user?.name || (isTeamLeader(user) ? 'Team Leader' : 'Manager')
        }).catch(console.error)
      }

      setSelectedLeadIds([])
      setBulkTargetCounselor('')
      await fetchLeads()
    } catch (err: any) {
      console.error('Failed to bulk reassign leads:', err)
      alert(err?.message || 'Failed to bulk reassign leads.')
      await fetchLeads()
    } finally {
      setBulkProcessing(false)
    }
  }

  const handleBulkUpdatePriority = async (newPriority: string) => {
    if (selectedLeadIds.length === 0) return
    const val = newPriority === 'UNSET' ? null : newPriority

    // Check if any selected lead is in Junk/duplicate
    const junkSelected = selectedLeadIds.filter(id => {
      const l = leads.find(lead => lead.id === id)
      return l?.stage === 'Junk/duplicate'
    })

    if (val && junkSelected.length > 0) {
      const shouldRevive = confirm(
        `${junkSelected.length} of the selected leads are currently in "Junk/duplicate" stage.\n\nSetting their priority to "${val}" will automatically revive them back to "New" stage so they appear in active calling.\n\nProceed and revive them to New?`
      )
      if (!shouldRevive) return

      try {
        await supabase
          .from('leads')
          .update({ priority: val, stage: 'New' })
          .in('id', junkSelected)

        const nonJunk = selectedLeadIds.filter(id => !junkSelected.includes(id))
        if (nonJunk.length > 0) {
          await supabase
            .from('leads')
            .update({ priority: val })
            .in('id', nonJunk)
        }

        setSelectedLeadIds([])
        await fetchLeads()
      } catch (err: any) {
        console.error('Failed to bulk update priority:', err)
        alert(err?.message || 'Failed to update priority.')
      }
      return
    }

    // Optimistic UI update
    setLeads(prev => prev.map(l => selectedLeadIds.includes(l.id) ? { ...l, priority: val } : l))

    try {
      await supabase.from('leads').update({ priority: val }).in('id', selectedLeadIds)
      setSelectedLeadIds([])
    } catch (err: any) {
      console.error('Failed to bulk update priority:', err)
      alert(err?.message || 'Failed to update priority.')
      fetchLeads()
    }
  }

  const handleUpdatePriority = async (leadId: string, newPriority: string) => {
    const val = newPriority || null
    const lead = leads.find(l => l.id === leadId)

    if (val && lead?.stage === 'Junk/duplicate') {
      const shouldRevive = confirm(
        `This lead is currently in "Junk/duplicate" stage.\n\nSetting priority to "${val}" will automatically revive this lead back to "New" stage so it appears in active calling.\n\nProceed and revive to New?`
      )
      if (!shouldRevive) return

      setLeads(prev => prev.map(l => l.id === leadId ? { ...l, priority: val, stage: 'New' } : l))
      await supabase.from('leads').update({ priority: val, stage: 'New' }).eq('id', leadId)
      const formattedPriority = val === 'Hot' ? '🔥 Hot' : val === 'Warm' ? '☀️ Warm' : val === 'Cold' ? '❄️ Cold' : val
      await supabase.from('activities').insert([{
        lead: leadId,
        user_id: user?.id,
        type: 'lead_revived',
        text: `Lead revived from Junk/duplicate to New and priority marked as ${formattedPriority}`,
        time: new Date().toISOString()
      }])
      await fetchLeads()
      return
    }
    
    // Optimistic UI update
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, priority: val } : l))

    // DB update
    await supabase.from('leads').update({ priority: val }).eq('id', leadId)
    
    // Log activity
    const label = val === 'Hot' ? '🔥 Hot' : val === 'Warm' ? '☀️ Warm' : val === 'Cold' ? '❄️ Cold' : '⚪ Unset'
    await supabase.from('activities').insert([{
      lead: leadId,
      user_id: user?.id,
      type: 'priority change',
      text: `Lead priority marked as ${label}`,
      time: new Date().toISOString()
    }])
  }

  const handleUpdateCallOutcome = async (leadId: string, outcome: string) => {
    const val = outcome || null
    const nowIso = new Date().toISOString()
    const targetLead = leads.find(l => l.id === leadId)
    const updatedMeta = {
      ...(targetLead?.metadata || {}),
      ...(val ? { last_call_at: nowIso, last_call_outcome: val } : {})
    }
    
    // Optimistic UI update
    setLeads(prev => prev.map(l => l.id === leadId ? { 
      ...l, 
      last_call_outcome: val,
      metadata: updatedMeta
    } : l))

    // DB update
    await supabase.from('leads').update({ 
      last_call_outcome: val,
      metadata: updatedMeta
    }).eq('id', leadId)

    if (val) {
      await supabase.from('activities').insert([{
        lead: leadId,
        user_id: user?.id,
        type: 'note',
        text: `Manual outcome note updated to ${val}`,
        time: nowIso
      }])

      if (val === 'Connected') {
        fetch('/api/meta/capi', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'call_connected',
            leadId,
            stage: targetLead?.stage,
            email: targetLead?.email,
            phone: targetLead?.phone,
            country: targetLead?.country,
          }),
        }).catch(console.error)
      }
    }
  }

  const getStageBadgeClass = (stage?: string | null): string => {
    const s = (stage || '').toLowerCase().trim()
    if (s === 'new') return 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100/80'
    if (s === 'ringing' || s === 'attempted contact') return 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100/80 font-semibold'
    if (s === 'call back' || s === 'callback') return 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100/80 font-semibold'
    if (s === 'not connected') return 'bg-orange-50 text-orange-800 border-orange-200 hover:bg-orange-100/80 font-semibold'
    if (s.startsWith('connect')) return 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100/80 font-semibold'
    if (s === 'qualified') return 'bg-teal-50 text-teal-800 border-teal-200 hover:bg-teal-100/80'
    if (s === 'counselling done') return 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100/80'
    if (s === 'documents in progress') return 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100/80'
    if (s === 'application submitted') return 'bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100/80'
    if (s === 'offer received') return 'bg-pink-50 text-pink-700 border-pink-200 hover:bg-pink-100/80'
    if (s === 'enrolled') return 'bg-green-100 text-green-900 border-green-300 font-bold hover:bg-green-200/80'
    if (s === 'future prospect') return 'bg-cyan-50 text-cyan-800 border-cyan-200 hover:bg-cyan-100/80 font-semibold'
    if (s === 'not reachable') return 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100/80'
    if (s === 'not interested') return 'bg-gray-100 text-gray-700 border-gray-200 hover:bg-gray-200/80'
    if (s === 'lost') return 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100/80'
    if (s === 'junk/duplicate') return 'bg-gray-200 text-gray-600 border-gray-300 hover:bg-gray-300/80'
    return 'bg-gray-100 text-gray-700 border-gray-200 hover:bg-gray-200/80'
  }

  const handleUpdateLeadStage = async (leadId: string, newStage: string) => {
    if (!newStage) return
    const lead = leads.find(l => l.id === leadId)
    if (!lead || lead.stage === newStage) return

    setUpdatingStageId(leadId)
    // Optimistic UI update
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, stage: newStage } : l))

    try {
      const { error } = await supabase
        .from('leads')
        .update({ stage: newStage })
        .eq('id', leadId)

      if (error) throw error

      await supabase.from('activities').insert([{
        lead: leadId,
        user_id: user?.id,
        type: newStage === 'Junk/duplicate' ? 'junk_marked' : 'stage change',
        text: `Changed stage to ${newStage}`,
        time: new Date().toISOString()
      }])

      // Sync stage change to Meta Conversions API (CAPI) in background
      fetch('/api/meta/capi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'stage_change',
          leadId,
          stage: newStage,
          email: lead.email,
          phone: lead.phone,
          country: lead.country,
        })
      }).catch(console.error)
    } catch (err: any) {
      console.error('Failed to update stage:', err)
      alert('Failed to update stage: ' + (err.message || 'Unknown error'))
      // Rollback
      setLeads(prev => prev.map(l => l.id === leadId ? { ...l, stage: lead.stage } : l))
    } finally {
      setUpdatingStageId(null)
    }
  }

  // Segregate SAP Program leads from Study Abroad / Visa Process so they never mix
  const modeScopedLeads = useMemo(() => {
    if (isSapMode) {
      return leads.filter(l => getLeadServiceType(l) === 'sap_program')
    }
    return leads.filter(l => getLeadServiceType(l) !== 'sap_program')
  }, [leads, isSapMode])

  const totalSapLeadCount = useMemo(() => {
    return leads.filter(l => getLeadServiceType(l) === 'sap_program').length
  }, [leads])

  // Scope all leads by counselor filter first so tab counts are always accurate
  const counselorFilteredAllLeads = useMemo(() => {
    if (selectedCounselor === 'ALL') return modeScopedLeads
    if (selectedCounselor === 'UNASSIGNED') return modeScopedLeads.filter(l => !l.owner_id)
    if (selectedCounselor === 'MY_POOL') return modeScopedLeads.filter(l => l.owner_id === user?.id)
    return modeScopedLeads.filter(l => l.owner_id === selectedCounselor)
  }, [modeScopedLeads, selectedCounselor, user?.id])

  // Counts for the primary view switcher tabs (scoped by selected counselor)
  const activeCount = counselorFilteredAllLeads.filter(l => l.stage !== 'Enrolled' && l.stage !== 'Junk/duplicate').length
  const enrolledCount = counselorFilteredAllLeads.filter(l => l.stage === 'Enrolled').length
  const junkCount = counselorFilteredAllLeads.filter(l => l.stage === 'Junk/duplicate').length
  const totalCount = counselorFilteredAllLeads.length

  // Base pool depending on current tab and selectedStage
  const counselorScopedPool = useMemo(() => {
    // If a specific stage is selected, override tab restriction if filtering Enrolled or Junk
    if (selectedStage !== 'ALL') {
      if (selectedStage === 'Enrolled' && activeTab === 'active') {
        return counselorFilteredAllLeads.filter(l => (l.stage || 'New') === selectedStage)
      }
      if (selectedStage === 'Junk/duplicate' && activeTab === 'active') {
        return counselorFilteredAllLeads.filter(l => (l.stage || 'New') === selectedStage)
      }
    }
    if (activeTab === 'active') {
      return counselorFilteredAllLeads.filter(l => l.stage !== 'Enrolled' && l.stage !== 'Junk/duplicate')
    }
    if (activeTab === 'enrolled') {
      return counselorFilteredAllLeads.filter(l => l.stage === 'Enrolled')
    }
    if (activeTab === 'junk') {
      return counselorFilteredAllLeads.filter(l => l.stage === 'Junk/duplicate')
    }
    return counselorFilteredAllLeads
  }, [counselorFilteredAllLeads, activeTab, selectedStage])

  // Pre-calculate count of leads per stage within the counselor's pool
  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (let i = 0; i < counselorFilteredAllLeads.length; i++) {
      const s = counselorFilteredAllLeads[i].stage || 'New'
      counts[s] = (counts[s] || 0) + 1
      if (s === 'Connect 1') {
        counts['Not Connected 1'] = (counts['Not Connected 1'] || 0) + 1
      } else if (s === 'Connect 2') {
        counts['Not Connected 2'] = (counts['Not Connected 2'] || 0) + 1
      } else if (s === 'Connect 3') {
        counts['Not Connected 3'] = (counts['Not Connected 3'] || 0) + 1
      } else if (s === 'Connected 1') {
        counts['Connected'] = (counts['Connected'] || 0) + 1
      }
    }
    return counts
  }, [counselorFilteredAllLeads])

  const basePool = counselorScopedPool

  // Single-pass memoized count calculation across priorities and service tracks
  const {
    hotCount,
    warmCount,
    coldCount,
    unsetCount,
    studyAbroadCount,
    visaProcessCount,
    sapFicoCount,
    sapHanaCount,
    sapS4HanaCount,
    sapPmCount
  } = useMemo(() => {
    let hot = 0, warm = 0, cold = 0, unset = 0, study = 0, visa = 0
    let fico = 0, hana = 0, s4 = 0, pm = 0
    for (let i = 0; i < counselorScopedPool.length; i++) {
      const l = counselorScopedPool[i]
      if (l.priority === 'Hot') hot++
      else if (l.priority === 'Warm') warm++
      else if (l.priority === 'Cold') cold++
      else if (!l.priority) unset++

      const sType = getLeadServiceType(l)
      if (sType === 'visa_process') visa++
      else if (sType === 'study_abroad') study++

      if (isSapMode) {
        const sub = detectSapSubProgram(l)
        if (sub === 'SAP FICO') fico++
        else if (sub === 'SAP HANA') hana++
        else if (sub === 'SAP S/4HANA') s4++
        else if (sub === 'SAP PM') pm++
      }
    }
    return {
      hotCount: hot,
      warmCount: warm,
      coldCount: cold,
      unsetCount: unset,
      studyAbroadCount: study,
      visaProcessCount: visa,
      sapFicoCount: fico,
      sapHanaCount: hana,
      sapS4HanaCount: s4,
      sapPmCount: pm
    }
  }, [counselorScopedPool, isSapMode])

  // Helper to test if a lead created_at falls inside selected date filter
  const matchesDateFilter = useCallback((createdAtStr: string | null | undefined): boolean => {
    if (selectedDatePreset === 'ALL') return true
    if (!createdAtStr) return false

    const leadDate = new Date(createdAtStr)
    if (isNaN(leadDate.getTime())) return false

    const now = new Date()
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999)

    if (selectedDatePreset === 'today') {
      return leadDate >= startOfToday && leadDate <= endOfToday
    }

    if (selectedDatePreset === 'yesterday') {
      const startOfYesterday = new Date(startOfToday.getTime() - 24 * 60 * 60 * 1000)
      const endOfYesterday = new Date(endOfToday.getTime() - 24 * 60 * 60 * 1000)
      return leadDate >= startOfYesterday && leadDate <= endOfYesterday
    }

    if (selectedDatePreset === 'last7') {
      const startOf7DaysAgo = new Date(startOfToday.getTime() - 7 * 24 * 60 * 60 * 1000)
      return leadDate >= startOf7DaysAgo && leadDate <= endOfToday
    }

    if (selectedDatePreset === 'last30') {
      const startOf30DaysAgo = new Date(startOfToday.getTime() - 30 * 24 * 60 * 60 * 1000)
      return leadDate >= startOf30DaysAgo && leadDate <= endOfToday
    }

    if (selectedDatePreset === 'this_month') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
      return leadDate >= startOfMonth && leadDate <= endOfToday
    }

    if (selectedDatePreset === 'custom') {
      if (customStartDate) {
        const s = new Date(customStartDate)
        s.setHours(0, 0, 0, 0)
        if (leadDate < s) return false
      }
      if (customEndDate) {
        const e = new Date(customEndDate)
        e.setHours(23, 59, 59, 999)
        if (leadDate > e) return false
      }
      return true
    }

    return true
  }, [selectedDatePreset, customStartDate, customEndDate])

  // Helper to determine if a lead has already been called or attempted
  const isLeadCalled = useCallback((l: any): boolean => {
    if (l.last_call_outcome) return true
    if (typeof l.attempts === 'number' && l.attempts > 0) return true
    if (l.metadata?.last_call_at || l.metadata?.last_call_outcome) return true
    if (l.stage && !['New', 'Unassigned'].includes(l.stage)) return true
    return false
  }, [])

  // Count of pending (uncalled) leads in current pool
  const pendingCallCount = useMemo(() => {
    let count = 0
    for (let i = 0; i < counselorScopedPool.length; i++) {
      if (!isLeadCalled(counselorScopedPool[i])) count++
    }
    return count
  }, [counselorScopedPool, isLeadCalled])

  // Memoized filtered leads based on priority, call outcome, country, programme level, and date
  // Sorted: Uncalled / Pending leads stay at the TOP (newest first).
  // Once called, leads move DOWN into the lower section in descending order.
  const filteredLeads = useMemo(() => {
    const list = counselorScopedPool.filter(l => {
      if (selectedPriority !== 'ALL') {
        if (selectedPriority === 'UNSET' && l.priority) return false
        if (selectedPriority !== 'UNSET' && l.priority !== selectedPriority) return false
      }

      if (selectedOutcome !== 'ALL') {
        if (selectedOutcome === 'UNSET' && isLeadCalled(l)) return false
        if (selectedOutcome !== 'UNSET' && l.last_call_outcome !== selectedOutcome) return false
      }

      if (selectedStage !== 'ALL') {
        const leadStage = l.stage || 'New'
        if (selectedStage === 'Not Connected 1') {
          if (leadStage !== 'Not Connected 1' && leadStage !== 'Connect 1') return false
        } else if (selectedStage === 'Not Connected 2') {
          if (leadStage !== 'Not Connected 2' && leadStage !== 'Connect 2') return false
        } else if (selectedStage === 'Not Connected 3') {
          if (leadStage !== 'Not Connected 3' && leadStage !== 'Connect 3') return false
        } else if (selectedStage === 'Connected') {
          if (leadStage !== 'Connected' && leadStage !== 'Connected 1') return false
        } else if (leadStage !== selectedStage) {
          return false
        }
      }

      if (selectedCountry !== 'ALL') {
        if (!matchesCountryFilter(l, selectedCountry)) return false
      }

      if (selectedProgramme !== 'ALL') {
        if (!matchesProgrammeFilter(l, selectedProgramme)) return false
      }

      if (!matchesDateFilter(l.created_at)) {
        return false
      }

      // Service Stream Track Filter: Study Abroad vs Visa Process
      if (serviceTrack !== 'all') {
        if (getLeadServiceType(l) !== serviceTrack) return false
      }

      return true
    })

    return list.sort((a, b) => {
      const aCalled = isLeadCalled(a)
      const bCalled = isLeadCalled(b)

      // 1. Uncalled leads come FIRST at the top
      if (!aCalled && bCalled) return -1
      if (aCalled && !bCalled) return 1

      // 2. Both uncalled: newest first (created_at descending)
      if (!aCalled && !bCalled) {
        const aTime = a.created_at ? new Date(a.created_at).getTime() : 0
        const bTime = b.created_at ? new Date(b.created_at).getTime() : 0
        return bTime - aTime
      }

      // 3. Both called: descending order (newest called or newest created)
      const aCallTime = a.metadata?.last_call_at ? new Date(a.metadata.last_call_at).getTime() : (a.created_at ? new Date(a.created_at).getTime() : 0)
      const bCallTime = b.metadata?.last_call_at ? new Date(b.metadata.last_call_at).getTime() : (b.created_at ? new Date(b.created_at).getTime() : 0)
      return bCallTime - aCallTime
    })
  }, [counselorScopedPool, selectedPriority, selectedOutcome, selectedStage, selectedCountry, selectedProgramme, serviceTrack, matchesDateFilter, isLeadCalled])

  // Progressive slice of leads for instant initial and filtered table paints (< 16ms INP)
  const visibleLeads = useMemo(() => {
    return filteredLeads.slice(0, displayLimit)
  }, [filteredLeads, displayLimit])

  // Single-pass stage grouping for Kanban board view
  const leadsByStage = useMemo(() => {
    const map: Record<string, any[]> = {}
    for (let i = 0; i < filteredLeads.length; i++) {
      const s = filteredLeads[i].stage || 'New'
      if (!map[s]) map[s] = []
      map[s].push(filteredLeads[i])
    }
    return map
  }, [filteredLeads])

  // Dynamically detect any other countries present in leads that are not in the predefined dropdown
  const dynamicExtraCountries = useMemo(() => {
    const known = new Set([
      'usa', 'uk', 'canada', 'australia', 'germany', 'ireland', 'europe',
      'saudi arabia', 'south africa', 'philippines', 'indonesia', 'denmark',
      'netherlands', 'trinidad & tobago', 'trinidad and tobago', 'uae', 'india',
      'france', 'yemen', 'oman', 'bangladesh', 'nepal', 'ghana', 'pakistan',
      'qatar', 'egypt', 'ethiopia', 'italy', 'japan', 'sudan', 'kuwait',
      'lebanon', 'turkey', 'zimbabwe', 'albania', 'north macedonia', 'gabon',
      'dr congo', 'myanmar'
    ])
    const extra = new Set<string>()
    for (let i = 0; i < leads.length; i++) {
      const c = getLeadEffectiveCountry(leads[i])
      if (c && !known.has(c.toLowerCase().trim())) {
        extra.add(c.trim())
      }
    }
    return Array.from(extra).sort()
  }, [leads])

  // Close export dropdown on outside click
  useEffect(() => {
    if (!showExportMenu) return
    const handleOutsideClick = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false)
      }
    }
    document.addEventListener('mousedown', handleOutsideClick)
    return () => document.removeEventListener('mousedown', handleOutsideClick)
  }, [showExportMenu])

  const handleExportLeads = (format: ExportFormat, scope: 'filtered' | 'selected' | 'all' = 'filtered') => {
    let targetLeads: any[] = []
    const basePrefix = isSapMode ? 'bridgewell_sap_leads' : 'bridgewell_leads'
    let prefix = basePrefix

    if (scope === 'selected') {
      const selectedSet = new Set(selectedLeadIds)
      targetLeads = modeScopedLeads.filter(l => selectedSet.has(l.id))
      prefix = isSapMode ? 'bridgewell_sap_selected_leads' : 'bridgewell_selected_leads'
    } else if (scope === 'all') {
      targetLeads = modeScopedLeads
      prefix = isSapMode ? 'bridgewell_sap_all_leads' : 'bridgewell_all_leads'
    } else {
      targetLeads = filteredLeads
      const parts = [basePrefix, activeTab]
      if (selectedStage !== 'ALL') parts.push(selectedStage)
      if (selectedCountry !== 'ALL') parts.push(selectedCountry)
      if (selectedPriority !== 'ALL') parts.push(selectedPriority)
      prefix = parts.join('_')
    }

    if (targetLeads.length === 0) {
      alert('No leads available to export for this selection.')
      setShowExportMenu(false)
      return
    }

    const exportedCount = exportLeadsToFile(targetLeads, format, prefix)
    setShowExportMenu(false)
    setExportToast(`Exported ${exportedCount} lead${exportedCount === 1 ? '' : 's'} as .${format}`)
    setTimeout(() => setExportToast(null), 3500)
  }

  return (
    <div className="flex flex-col h-full bg-[#FDFDFD]">
      {/* Top Header */}
      <header className="px-8 py-5 border-b border-gray-200 flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white z-10 shrink-0">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-bold text-gray-900 tracking-tight flex items-center gap-2">
              <span>
                {isSapMode
                  ? (activeTab === 'enrolled' ? '💼 SAP Enrolled Students' : activeTab === 'junk' ? '🗑️ SAP Junk Archive' : activeTab === 'all' ? '💼 SAP Programs Master' : '💼 SAP Programs Leads')
                  : (activeTab === 'enrolled' ? '🎓 Enrolled Students' : activeTab === 'junk' ? '🗑️ Junk Leads Archive' : activeTab === 'all' ? 'All Leads Master' : 'Active Leads Pipeline')}
              </span>
            </h1>
            {searchQuery && (
              <span className="text-xs font-normal text-gray-500 bg-gray-100 px-2.5 py-1 rounded-md">
                Search: &ldquo;{searchQuery}&rdquo;
              </span>
            )}
            {selectedCounselor !== 'ALL' && (
              <span className="text-xs font-medium text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-md border border-indigo-200 flex items-center gap-1.5 shadow-2xs">
                <span>👤 Counselor: {
                  selectedCounselor === 'UNASSIGNED' ? 'Unassigned Leads' :
                  selectedCounselor === 'MY_POOL' ? 'My Allocated Pool' :
                  counselors.find(c => c.id === selectedCounselor)?.name || 'Selected Counselor'
                }</span>
                <button
                  type="button"
                  onClick={() => handleCounselorFilterChange('ALL')}
                  className="text-indigo-500 hover:text-indigo-900 font-bold text-sm leading-none ml-0.5 cursor-pointer"
                  title="Clear Counselor Filter"
                >×</button>
              </span>
            )}
            {selectedDatePreset !== 'ALL' && (
              <span className="text-xs font-medium text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200 flex items-center gap-1.5 shadow-2xs">
                <span>📅 Date: {selectedDatePreset === 'today' ? 'Today' : selectedDatePreset === 'yesterday' ? 'Yesterday' : selectedDatePreset === 'last7' ? 'Last 7 Days' : selectedDatePreset === 'last30' ? 'Last 30 Days' : selectedDatePreset === 'this_month' ? 'This Month' : customStartDate || customEndDate ? `${customStartDate || '...'} to ${customEndDate || '...'}` : 'Custom Range'}</span>
                <button
                  type="button"
                  onClick={() => { setSelectedDatePreset('ALL'); setCustomStartDate(''); setCustomEndDate(''); }}
                  className="text-emerald-600 hover:text-emerald-950 font-bold text-sm leading-none ml-0.5 cursor-pointer"
                  title="Clear Date Filter"
                >×</button>
              </span>
            )}
            <span className="text-xs bg-gray-100 text-gray-600 font-medium px-2 py-0.5 rounded-full border border-gray-200">
              {filteredLeads.length} {filteredLeads.length === 1 ? 'lead' : 'leads'}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-2xs">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
              Live Realtime Sync
            </span>
          </div>

          {/* Primary View Switcher: Active Leads vs Enrolled Students vs Junk vs All */}
          <div className="flex items-center gap-1.5 bg-gray-100/90 p-1 rounded-xl w-fit flex-wrap">
            <button
              onClick={() => handleTabChange('active')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer ${
                activeTab === 'active'
                  ? 'bg-white text-gray-900 shadow-xs ring-1 ring-black/5 font-bold'
                  : 'text-gray-500 hover:text-gray-900 hover:bg-gray-200/50'
              }`}
            >
              <span>⚡ Active Calling Leads</span>
              <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'active' ? 'bg-black text-white' : 'bg-gray-200 text-gray-700'
              }`}>
                {activeCount}
              </span>
            </button>

            <button
              onClick={() => handleTabChange('enrolled')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer ${
                activeTab === 'enrolled'
                  ? 'bg-emerald-600 text-white shadow-xs font-bold'
                  : 'text-gray-600 hover:text-emerald-700 hover:bg-emerald-50/50'
              }`}
            >
              <GraduationCap size={14} className={activeTab === 'enrolled' ? 'text-white' : 'text-emerald-600'} />
              <span>🎓 Enrolled Students</span>
              <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'enrolled' ? 'bg-white text-emerald-800' : 'bg-emerald-100 text-emerald-800'
              }`}>
                {enrolledCount}
              </span>
            </button>

            <button
              onClick={() => handleTabChange('junk')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer ${
                activeTab === 'junk'
                  ? 'bg-red-600 text-white shadow-xs font-bold'
                  : 'text-gray-600 hover:text-red-700 hover:bg-red-50/50'
              }`}
            >
              <Trash2 size={14} className={activeTab === 'junk' ? 'text-white' : 'text-red-500'} />
              <span>🗑️ Junk Leads</span>
              <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'junk' ? 'bg-white text-red-800' : 'bg-red-100 text-red-800'
              }`}>
                {junkCount}
              </span>
            </button>

            <button
              onClick={() => handleTabChange('all')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                activeTab === 'all'
                  ? 'bg-white text-gray-900 shadow-xs ring-1 ring-black/5 font-bold'
                  : 'text-gray-400 hover:text-gray-700 hover:bg-gray-200/50'
              }`}
              title="Show all leads including active, enrolled, and junk"
            >
              <span>All Master</span>
              <span className="text-[10px] text-gray-400">({totalCount})</span>
            </button>
          </div>

          {/* Service Stream Switcher: SAP Program Modules (in SAP mode) OR Study Abroad vs Visa Process */}
          {isSapMode ? (
            <div className="flex items-center gap-1 bg-gradient-to-r from-teal-50/90 to-emerald-50/90 border border-teal-200/80 p-1 rounded-xl w-fit shadow-2xs flex-wrap">
              <button
                onClick={() => {
                  startTransition(() => {
                    setSelectedProgramme('ALL')
                    setDisplayLimit(100)
                  })
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  selectedProgramme === 'ALL'
                    ? 'bg-teal-700 text-white shadow-xs font-bold'
                    : 'text-teal-800 hover:bg-white/80'
                }`}
                title="View all SAP Program leads"
              >
                <Briefcase size={13} />
                <span>All SAP Programs</span>
                <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                  selectedProgramme === 'ALL' ? 'bg-white text-teal-800' : 'bg-teal-100 text-teal-800'
                }`}>{basePool.length}</span>
              </button>

              <button
                onClick={() => {
                  startTransition(() => {
                    setSelectedProgramme('SAP FICO')
                    setDisplayLimit(100)
                  })
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  selectedProgramme === 'SAP FICO'
                    ? 'bg-teal-700 text-white shadow-xs font-bold'
                    : 'text-teal-800 hover:bg-white/80'
                }`}
                title="Filter SAP FICO leads only"
              >
                <span>SAP FICO</span>
                <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                  selectedProgramme === 'SAP FICO' ? 'bg-white text-teal-800' : 'bg-teal-100 text-teal-800'
                }`}>{sapFicoCount}</span>
              </button>

              <button
                onClick={() => {
                  startTransition(() => {
                    setSelectedProgramme('SAP HANA')
                    setDisplayLimit(100)
                  })
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  selectedProgramme === 'SAP HANA'
                    ? 'bg-teal-700 text-white shadow-xs font-bold'
                    : 'text-teal-800 hover:bg-white/80'
                }`}
                title="Filter SAP HANA leads only"
              >
                <span>SAP HANA</span>
                <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                  selectedProgramme === 'SAP HANA' ? 'bg-white text-teal-800' : 'bg-teal-100 text-teal-800'
                }`}>{sapHanaCount}</span>
              </button>

              <button
                onClick={() => {
                  startTransition(() => {
                    setSelectedProgramme('SAP S/4HANA')
                    setDisplayLimit(100)
                  })
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  selectedProgramme === 'SAP S/4HANA'
                    ? 'bg-teal-700 text-white shadow-xs font-bold'
                    : 'text-teal-800 hover:bg-white/80'
                }`}
                title="Filter SAP S/4HANA leads only"
              >
                <span>SAP S/4HANA</span>
                <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                  selectedProgramme === 'SAP S/4HANA' ? 'bg-white text-teal-800' : 'bg-teal-100 text-teal-800'
                }`}>{sapS4HanaCount}</span>
              </button>

              <button
                onClick={() => {
                  startTransition(() => {
                    setSelectedProgramme('SAP PM')
                    setDisplayLimit(100)
                  })
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  selectedProgramme === 'SAP PM'
                    ? 'bg-teal-700 text-white shadow-xs font-bold'
                    : 'text-teal-800 hover:bg-white/80'
                }`}
                title="Filter SAP PM (Project Management) leads only"
              >
                <span>SAP PM</span>
                <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                  selectedProgramme === 'SAP PM' ? 'bg-white text-teal-800' : 'bg-teal-100 text-teal-800'
                }`}>{sapPmCount}</span>
              </button>
            </div>
          ) : (
          <div className="flex items-center gap-1 bg-gradient-to-r from-blue-50/80 to-indigo-50/80 border border-blue-200/70 p-1 rounded-xl w-fit shadow-2xs flex-wrap">
            <button
              onClick={() => {
                startTransition(() => {
                  setServiceTrack('all')
                  setDisplayLimit(100)
                })
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                serviceTrack === 'all'
                  ? 'bg-white text-gray-900 shadow-xs ring-1 ring-black/5 font-bold'
                  : 'text-gray-600 hover:text-gray-900 hover:bg-white/60'
              }`}
              title="View all Study Abroad & Visa leads"
            >
              <span>🌐 Study &amp; Visa</span>
              <span className="text-[10px] text-gray-400">({basePool.length})</span>
            </button>

            <button
              onClick={() => {
                startTransition(() => {
                  setServiceTrack('study_abroad')
                  setDisplayLimit(100)
                })
              }}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer ${
                serviceTrack === 'study_abroad'
                  ? 'bg-blue-600 text-white shadow-xs font-bold'
                  : 'text-blue-700 hover:bg-white/80'
              }`}
              title="Show University Admissions & Course Shortlisting Leads"
            >
              <GraduationCap size={14} className={serviceTrack === 'study_abroad' ? 'text-white' : 'text-blue-600'} />
              <span>🎓 Study Abroad</span>
              <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                serviceTrack === 'study_abroad' ? 'bg-white text-blue-800' : 'bg-blue-100 text-blue-800'
              }`}>
                {studyAbroadCount}
              </span>
            </button>

            <button
              onClick={() => {
                startTransition(() => {
                  setServiceTrack('visa_process')
                  setDisplayLimit(100)
                })
              }}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-2 cursor-pointer ${
                serviceTrack === 'visa_process'
                  ? 'bg-indigo-600 text-white shadow-xs font-bold'
                  : 'text-indigo-700 hover:bg-white/80'
              }`}
              title="Show F-1 Visa Processing & SEVIS Leads"
            >
              <Globe size={14} className={serviceTrack === 'visa_process' ? 'text-white' : 'text-indigo-600'} />
              <span>🛂 Visa Process</span>
              <span className={`px-2 py-0.2 rounded-full text-[10px] font-bold ${
                serviceTrack === 'visa_process' ? 'bg-white text-indigo-800' : 'bg-indigo-100 text-indigo-800'
              }`}>
                {visaProcessCount}
              </span>
            </button>

            <Link
              href="/sap-leads"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-teal-800 bg-teal-50/90 hover:bg-teal-100 border border-teal-200/80 transition-all flex items-center gap-1.5"
              title="Open dedicated SAP Programs pipeline (SAP FICO, SAP HANA, etc.)"
            >
              <Briefcase size={13} className="text-teal-700" />
              <span>SAP Programs ({totalSapLeadCount})</span>
              <ArrowRight size={12} />
            </Link>
          </div>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* List / Kanban switcher */}
          <div className="flex bg-gray-100 p-1 rounded-lg">
            <button 
              onClick={() => setView('list')} 
              title="List View"
              className={`p-1.5 rounded-md transition-colors ${view === 'list' ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-900'}`}
            >
              <LayoutList size={16} />
            </button>
            <button 
              onClick={() => setView('kanban')} 
              title="Kanban Board View"
              className={`p-1.5 rounded-md transition-colors ${view === 'kanban' ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-900'}`}
            >
              <Kanban size={16} />
            </button>
          </div>

          {canManageLeads(user) && (
            <Link
              href="/reassign"
              className="bg-white border border-gray-200 hover:bg-gray-50 text-gray-800 px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all shadow-2xs"
              title="Drag & Drop Lead Re-assignment Board"
            >
              <ArrowLeftRight size={13} className="text-indigo-600" />
              <span className="hidden md:inline">Reassign Board</span>
            </Link>
          )}
          
          {canManageLeads(user) && (
            <div className="flex gap-2 relative" ref={exportMenuRef}>
              <button 
                onClick={() => setShowImportModal(true)}
                className="bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 px-3.5 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-all shadow-sm cursor-pointer"
              >
                <Upload size={15} /> <span>Import</span>
              </button>

              {/* Export Leads Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowExportMenu(v => !v)}
                  disabled={loading || leads.length === 0}
                  className="bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 px-3.5 py-2 rounded-lg text-sm font-semibold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                  title="Export filtered, selected, or all leads to Excel / CSV"
                >
                  <Download size={15} className="text-emerald-700" />
                  <span>Export</span>
                  <ChevronDown size={13} className={`text-emerald-700 transition-transform ${showExportMenu ? 'rotate-180' : ''}`} />
                </button>

                {showExportMenu && (
                  <div className="absolute right-0 top-full mt-2 w-72 bg-white border border-gray-200 rounded-xl shadow-xl z-50 p-2 animate-in fade-in slide-in-from-top-1 duration-150">
                    {selectedLeadIds.length > 0 && (
                      <div className="pb-2 mb-2 border-b border-gray-100">
                        <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-blue-700">
                          Selected Leads ({selectedLeadIds.length})
                        </div>
                        <button
                          type="button"
                          onClick={() => handleExportLeads('xlsx', 'selected')}
                          className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-blue-50 text-xs font-semibold text-gray-800 flex items-center justify-between transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <FileSpreadsheet size={14} className="text-emerald-600" />
                            Export Selected (.xlsx)
                          </span>
                          <span className="text-[10px] bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded font-bold">{selectedLeadIds.length}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleExportLeads('csv', 'selected')}
                          className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-blue-50 text-xs font-medium text-gray-700 flex items-center justify-between transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <Download size={14} className="text-gray-500" />
                            Export Selected (.csv)
                          </span>
                          <span className="text-[10px] bg-gray-100 text-gray-700 px-1.5 py-0.5 rounded font-bold">{selectedLeadIds.length}</span>
                        </button>
                      </div>
                    )}

                    <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-gray-400">
                      Current View / Filtered ({filteredLeads.length})
                    </div>
                    <button
                      type="button"
                      disabled={filteredLeads.length === 0}
                      onClick={() => handleExportLeads('xlsx', 'filtered')}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-emerald-50 disabled:opacity-40 text-xs font-semibold text-gray-800 flex items-center justify-between transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <FileSpreadsheet size={14} className="text-emerald-600" />
                        Download Excel (.xlsx)
                      </span>
                      <span className="text-[10px] bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded font-bold">{filteredLeads.length}</span>
                    </button>
                    <button
                      type="button"
                      disabled={filteredLeads.length === 0}
                      onClick={() => handleExportLeads('csv', 'filtered')}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-gray-100 disabled:opacity-40 text-xs font-medium text-gray-700 flex items-center justify-between transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <Download size={14} className="text-gray-500" />
                        Download CSV (.csv)
                      </span>
                      <span className="text-[10px] bg-gray-100 text-gray-700 px-1.5 py-0.5 rounded font-bold">{filteredLeads.length}</span>
                    </button>

                    {leads.length !== filteredLeads.length && (
                      <div className="pt-2 mt-2 border-t border-gray-100">
                        <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-gray-400">
                          All Master Leads ({leads.length})
                        </div>
                        <button
                          type="button"
                          onClick={() => handleExportLeads('xlsx', 'all')}
                          className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-gray-100 text-xs font-semibold text-gray-800 flex items-center justify-between transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <FileSpreadsheet size={14} className="text-indigo-600" />
                            Export All Leads (.xlsx)
                          </span>
                          <span className="text-[10px] bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded font-bold">{leads.length}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <button 
                onClick={() => setShowModal(true)}
                className="bg-black hover:bg-gray-800 text-white px-3.5 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-all shadow-sm cursor-pointer"
              >
                <Plus size={15} /> <span>Add Lead</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Priority Filter Toolbar */}
      <div className="px-8 py-3 bg-gray-50/80 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1 mr-1">
            <Filter size={13} className="text-gray-400" /> Filter:
          </span>

          {/* All */}
          <button
            onClick={() => {
              startTransition(() => {
                setSelectedPriority('ALL')
                setDisplayLimit(100)
              })
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              selectedPriority === 'ALL'
                ? 'bg-black text-white shadow-sm'
                : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-100'
            }`}
          >
            {activeTab === 'active'
              ? `All Active (${activeCount})`
              : activeTab === 'enrolled'
              ? `All Enrolled (${enrolledCount})`
              : `All Leads (${totalCount})`}
          </button>

          {/* Hot */}
          <button
            onClick={() => {
              startTransition(() => {
                setSelectedPriority('Hot')
                setDisplayLimit(100)
              })
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 ${
              selectedPriority === 'Hot'
                ? 'bg-rose-600 text-white shadow-sm ring-2 ring-rose-200 font-semibold'
                : 'bg-white border border-rose-200 text-rose-700 hover:bg-rose-50'
            }`}
          >
            <span>🔥 Hot Leads</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
              selectedPriority === 'Hot' ? 'bg-rose-700 text-white' : 'bg-rose-100 text-rose-800'
            }`}>
              {hotCount}
            </span>
          </button>

          {/* Warm */}
          <button
            onClick={() => {
              startTransition(() => {
                setSelectedPriority('Warm')
                setDisplayLimit(100)
              })
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 ${
              selectedPriority === 'Warm'
                ? 'bg-amber-600 text-white shadow-sm ring-2 ring-amber-200 font-semibold'
                : 'bg-white border border-amber-200 text-amber-800 hover:bg-amber-50'
            }`}
          >
            <span>☀️ Warm Leads</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
              selectedPriority === 'Warm' ? 'bg-amber-700 text-white' : 'bg-amber-100 text-amber-800'
            }`}>
              {warmCount}
            </span>
          </button>

          {/* Cold */}
          <button
            onClick={() => {
              startTransition(() => {
                setSelectedPriority('Cold')
                setDisplayLimit(100)
              })
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 ${
              selectedPriority === 'Cold'
                ? 'bg-blue-600 text-white shadow-sm ring-2 ring-blue-200 font-semibold'
                : 'bg-white border border-blue-200 text-blue-700 hover:bg-blue-50'
            }`}
          >
            <span>❄️ Cold Leads</span>
            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
              selectedPriority === 'Cold' ? 'bg-blue-700 text-white' : 'bg-blue-100 text-blue-800'
            }`}>
              {coldCount}
            </span>
          </button>

          {/* Unset */}
          {unsetCount > 0 && (
            <button
              onClick={() => {
                startTransition(() => {
                  setSelectedPriority('UNSET')
                  setDisplayLimit(100)
                })
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                selectedPriority === 'UNSET'
                  ? 'bg-gray-800 text-white shadow-sm font-semibold'
                  : 'bg-white border border-gray-200 text-gray-500 hover:bg-gray-100'
              }`}
            >
              ⚪ Unset ({unsetCount})
            </button>
          )}

          {/* Outcome Filter */}
          <div className="flex items-center gap-1.5 sm:border-l sm:border-gray-200 sm:pl-3 sm:ml-1">
            <span className="text-xs text-gray-400 font-medium whitespace-nowrap">Call Status:</span>
            <select
              value={selectedOutcome}
              onChange={(e) => {
                const val = e.target.value
                startTransition(() => {
                  setSelectedOutcome(val)
                  setDisplayLimit(100)
                })
              }}
              className="bg-white border border-gray-200 text-gray-700 text-xs rounded-lg px-2.5 py-1.5 font-medium outline-none shadow-xs hover:bg-gray-50 focus:ring-2 focus:ring-gray-200 transition-all cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="UNSET">⚡ Pending Call ({pendingCallCount})</option>
              <option value="Connected">📞 Connected</option>
              <option value="Ringing">🔔 Ringing</option>
              <option value="Call back">📞 Call Back</option>
              <option value="Not Connected">📵 Not Connected</option>
              <option value="Wrong Num">↪️ Wrong Num</option>
            </select>
          </div>

          {/* Stage Filter */}
          <div className="flex items-center gap-1.5 sm:border-l sm:border-gray-200 sm:pl-3 sm:ml-1">
            <span className="text-xs text-gray-400 font-medium whitespace-nowrap flex items-center gap-1">
              <Layers size={13} className="text-indigo-600" /> Stage:
            </span>
            <select
              value={selectedStage}
              onChange={(e) => {
                const val = e.target.value
                startTransition(() => {
                  setSelectedStage(val)
                  setDisplayLimit(100)
                  if (val === 'Enrolled' && activeTab === 'active') {
                    setActiveTab('enrolled')
                  } else if (val === 'Junk/duplicate' && activeTab === 'active') {
                    setActiveTab('junk')
                  } else if (val !== 'ALL' && val !== 'Enrolled' && val !== 'Junk/duplicate' && (activeTab === 'enrolled' || activeTab === 'junk')) {
                    setActiveTab('active')
                  }
                })
              }}
              className="bg-white border border-indigo-200 text-indigo-900 text-xs rounded-lg px-2.5 py-1.5 font-semibold outline-none shadow-xs hover:bg-indigo-50/50 focus:ring-2 focus:ring-indigo-200 transition-all cursor-pointer"
            >
              <option value="ALL">🏷️ All Stages</option>
              {(stages.length > 0 ? stages : DEFAULT_STAGES).map((stg) => {
                const count = stageCounts[stg] || 0
                return (
                  <option key={stg} value={stg}>
                    {getStageEmoji(stg)} {stg} ({count})
                  </option>
                )
              })}
            </select>
          </div>

          {/* Country / Ad Campaign Filter */}
          <div className="flex items-center gap-1.5 sm:border-l sm:border-gray-200 sm:pl-3 sm:ml-1">
            <span className="text-xs text-gray-400 font-medium whitespace-nowrap flex items-center gap-1">
              <Globe size={12} className="text-gray-400" /> Ad Country:
            </span>
            <select
              value={selectedCountry}
              onChange={(e) => {
                const val = e.target.value
                startTransition(() => {
                  setSelectedCountry(val)
                  setDisplayLimit(100)
                })
              }}
              className="bg-white border border-blue-200 text-blue-900 text-xs rounded-lg px-2.5 py-1.5 font-semibold outline-none shadow-xs hover:bg-blue-50/50 focus:ring-2 focus:ring-blue-200 transition-all cursor-pointer"
            >
              <option value="ALL">🌐 All Countries</option>
              <option value="USA">🇺🇸 USA Ad Leads</option>
              <option value="UK">🇬🇧 UK Ad Leads</option>
              <option value="Canada">🇨🇦 Canada Ad Leads</option>
              <option value="Australia">🇦🇺 Australia Ad Leads</option>
              <option value="Germany">🇩🇪 Germany Ad Leads</option>
              <option value="Ireland">🇮🇪 Ireland Ad Leads</option>
              <option value="Europe">🇪🇺 Europe Ad Leads</option>
              <option value="Saudi Arabia">🇸🇦 Saudi Arabia Leads</option>
              <option value="South Africa">🇿🇦 South Africa Leads</option>
              <option value="Philippines">🇵🇭 Philippines Leads</option>
              <option value="Indonesia">🇮🇩 Indonesia Leads</option>
              <option value="Denmark">🇩🇰 Denmark Leads</option>
              <option value="Netherlands">🇳🇱 Netherlands Leads</option>
              <option value="Trinidad & Tobago">🇹🇹 Trinidad &amp; Tobago Leads</option>
              <option value="UAE">🇦🇪 UAE Ad Leads</option>
              <option value="India">🇮🇳 India Leads</option>
              <option value="France">🇫🇷 France Leads</option>
              <option value="Yemen">🇾🇪 Yemen Leads</option>
              <option value="Oman">🇴🇲 Oman Leads</option>
              <option value="Bangladesh">🇧🇩 Bangladesh Leads</option>
              <option value="Nepal">🇳🇵 Nepal Leads</option>
              <option value="Ghana">🇬🇭 Ghana Leads</option>
              <option value="Pakistan">🇵🇰 Pakistan Leads</option>
              <option value="Qatar">🇶🇦 Qatar Leads</option>
              <option value="Egypt">🇪🇬 Egypt Leads</option>
              <option value="Ethiopia">🇪🇹 Ethiopia Leads</option>
              <option value="Italy">🇮🇹 Italy Leads</option>
              <option value="Japan">🇯🇵 Japan Leads</option>
              <option value="Sudan">🇸🇩 Sudan Leads</option>
              <option value="Kuwait">🇰🇼 Kuwait Leads</option>
              <option value="Lebanon">🇱🇧 Lebanon Leads</option>
              <option value="Turkey">🇹🇷 Turkey Leads</option>
              <option value="Zimbabwe">🇿🇼 Zimbabwe Leads</option>
              <option value="Albania">🇦🇱 Albania Leads</option>
              <option value="North Macedonia">🇲🇰 North Macedonia Leads</option>
              <option value="Gabon">🇬🇦 Gabon Leads</option>
              <option value="DR Congo">🇨🇩 DR Congo Leads</option>
              <option value="Myanmar">🇲🇲 Myanmar Leads</option>
              {dynamicExtraCountries.map(c => (
                <option key={c} value={c}>{getCountryFlag(c)} {c} Leads</option>
              ))}
            </select>
          </div>

          {/* Programme / Degree Level Filter */}
          <div className="flex items-center gap-1.5 sm:border-l sm:border-gray-200 sm:pl-3 sm:ml-1">
            <span className="text-xs text-gray-400 font-medium whitespace-nowrap flex items-center gap-1">
              {isSapMode ? <Briefcase size={13} className="text-teal-600" /> : <GraduationCap size={13} className="text-purple-600" />} {isSapMode ? 'SAP Module:' : 'Degree:'}
            </span>
            <select
              value={selectedProgramme}
              onChange={(e) => {
                const val = e.target.value
                startTransition(() => {
                  setSelectedProgramme(val)
                  setDisplayLimit(100)
                })
              }}
              className={`bg-white border text-xs rounded-lg px-2.5 py-1.5 font-semibold outline-none shadow-xs transition-all cursor-pointer ${
                isSapMode
                  ? 'border-teal-200 text-teal-900 hover:bg-teal-50/50 focus:ring-2 focus:ring-teal-200'
                  : 'border-purple-200 text-purple-900 hover:bg-purple-50/50 focus:ring-2 focus:ring-purple-200'
              }`}
            >
              {isSapMode ? (
                <>
                  <option value="ALL">💼 All SAP Modules</option>
                  {SAP_SUB_PROGRAMS.map(mod => (
                    <option key={mod} value={mod}>💼 {mod}</option>
                  ))}
                </>
              ) : (
                <>
                  <option value="ALL">🎓 All Degrees</option>
                  <option value="Master">🎓 Master</option>
                  <option value="Bachelor">🎓 Bachelor</option>
                  <option value="Doctorate">🎓 Doctorate</option>
                </>
              )}
            </select>
          </div>

          {/* Date Filter */}
          <div className="flex items-center gap-1.5 sm:border-l sm:border-gray-200 sm:pl-3 sm:ml-1">
            <span className="text-xs text-gray-400 font-medium whitespace-nowrap flex items-center gap-1">
              <Calendar size={13} className="text-emerald-600" /> Date:
            </span>
            <select
              value={selectedDatePreset}
              onChange={(e) => {
                const val = e.target.value
                startTransition(() => {
                  setSelectedDatePreset(val)
                  setDisplayLimit(100)
                })
              }}
              className="bg-white border border-emerald-300 text-emerald-900 text-xs rounded-lg px-2.5 py-1.5 font-semibold outline-none shadow-xs hover:bg-emerald-50/50 focus:ring-2 focus:ring-emerald-200 transition-all cursor-pointer"
            >
              <option value="ALL">📅 All Dates</option>
              <option value="today">⚡ Today</option>
              <option value="yesterday">⏪ Yesterday</option>
              <option value="last7">🗓️ Last 7 Days</option>
              <option value="last30">📅 Last 30 Days</option>
              <option value="this_month">📆 This Month</option>
              <option value="custom">✏️ Custom Range...</option>
            </select>

            {selectedDatePreset === 'custom' && (
              <div className="flex items-center gap-1 bg-white border border-emerald-300 rounded-lg p-1 shadow-2xs">
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => {
                    const val = e.target.value
                    startTransition(() => {
                      setCustomStartDate(val)
                      setDisplayLimit(100)
                    })
                  }}
                  className="text-[11px] font-medium text-gray-700 outline-none px-1.5 py-0.5 bg-gray-50 border border-gray-200 rounded"
                  title="Start Date (From)"
                />
                <span className="text-[10px] text-gray-400 font-bold px-0.5">to</span>
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => {
                    const val = e.target.value
                    startTransition(() => {
                      setCustomEndDate(val)
                      setDisplayLimit(100)
                    })
                  }}
                  className="text-[11px] font-medium text-gray-700 outline-none px-1.5 py-0.5 bg-gray-50 border border-gray-200 rounded"
                  title="End Date (To)"
                />
              </div>
            )}
          </div>

          {/* Counselor Filter (For Managers & Team Leaders) */}
          {(isManager(user) || isTeamLeader(user)) && (
            <div className="flex items-center gap-1.5 sm:border-l sm:border-gray-200 sm:pl-3 sm:ml-1">
              <span className="text-xs text-gray-400 font-medium whitespace-nowrap flex items-center gap-1">
                <Users size={13} className="text-indigo-600" /> Counselor:
              </span>
              <select
                value={selectedCounselor}
                onChange={(e) => handleCounselorFilterChange(e.target.value)}
                className="bg-white border border-indigo-200 text-indigo-900 text-xs rounded-lg px-2.5 py-1.5 font-semibold outline-none shadow-xs hover:bg-indigo-50/50 focus:ring-2 focus:ring-indigo-200 transition-all cursor-pointer"
              >
                {isManager(user) ? (
                  <>
                    <option value="ALL">👥 All Counselors ({leads.length})</option>
                    <option value="UNASSIGNED">⚪ Unassigned Leads ({leadCountsByCounselor.unassigned})</option>
                    {counselors.map(c => {
                      const count = leadCountsByCounselor.counts[c.id] || 0
                      return (
                        <option key={c.id} value={c.id}>
                          👤 {c.name} ({count})
                        </option>
                      )
                    })}
                  </>
                ) : (
                  <>
                    <option value="ALL">👥 All Team Leads ({leads.length})</option>
                    <option value="MY_POOL">
                      👑 My Allocated Pool ({leadCountsByCounselor.counts[user?.id || ''] || 0})
                    </option>
                    {assignableCounselors
                      .filter(c => c.id !== user?.id)
                      .map(c => {
                        const count = leadCountsByCounselor.counts[c.id] || 0
                        return (
                          <option key={c.id} value={c.id}>
                            👤 {c.name} ({count})
                          </option>
                        )
                      })}
                  </>
                )}
              </select>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Quick Select All in Toolbar */}
          {filteredLeads.length > 0 && (
            <button
              type="button"
              onClick={toggleSelectAllLeads}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 border shadow-2xs cursor-pointer ${
                selectedLeadIds.length === filteredLeads.length && filteredLeads.length > 0
                  ? 'bg-blue-600 text-white border-blue-700'
                  : selectedLeadIds.length > 0
                  ? 'bg-blue-50 text-blue-700 border-blue-300'
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-100'
              }`}
            >
              <CheckSquare size={13} />
              <span>
                {selectedLeadIds.length === filteredLeads.length && filteredLeads.length > 0
                  ? `Deselect All (${filteredLeads.length})`
                  : selectedLeadIds.length > 0
                  ? `Selected (${selectedLeadIds.length}/${filteredLeads.length})`
                  : `Select All (${filteredLeads.length})`}
              </span>
            </button>
          )}

          {/* Custom Select N button — only for TL / Admin who can assign leads */}
          {canManageLeads(user) && filteredLeads.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowCustomSelectPopover(v => v === 'toolbar' ? null : 'toolbar')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 border shadow-2xs cursor-pointer bg-white text-gray-700 border-gray-200 hover:bg-gray-100"
                title="Select a custom number of leads from the top of the list"
              >
                <span>⚡ Custom Select</span>
                <span className="text-gray-400 text-[10px]">▾</span>
              </button>

              {showCustomSelectPopover === 'toolbar' && (
                <div className="absolute left-0 top-full mt-1.5 z-50 bg-white border border-gray-200 rounded-xl shadow-lg p-3 w-56">
                  <p className="text-[11px] font-bold text-gray-700 mb-2">Select top N leads from list</p>
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {[10, 20, 30, 50].filter(n => n <= filteredLeads.length).map(n => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => selectTopN(n)}
                        className="px-3 py-1 text-xs font-bold rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 cursor-pointer transition-colors"
                      >
                        Top {n}
                      </button>
                    ))}
                    {filteredLeads.length > 0 && (
                      <button
                        type="button"
                        onClick={() => selectTopN(filteredLeads.length)}
                        className="px-3 py-1 text-xs font-bold rounded-lg bg-gray-100 text-gray-700 border border-gray-300 hover:bg-gray-200 cursor-pointer transition-colors"
                      >
                        All {filteredLeads.length}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={filteredLeads.length}
                      placeholder={`1–${filteredLeads.length}`}
                      value={customSelectInput}
                      onChange={e => setCustomSelectInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          const n = parseInt(customSelectInput, 10)
                          if (!isNaN(n) && n > 0) selectTopN(Math.min(n, filteredLeads.length))
                        }
                      }}
                      className="flex-1 text-xs border border-gray-300 rounded-lg px-2 py-1 outline-none focus:ring-2 focus:ring-blue-400"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const n = parseInt(customSelectInput, 10)
                        if (!isNaN(n) && n > 0) selectTopN(Math.min(n, filteredLeads.length))
                      }}
                      className="px-2.5 py-1 text-xs font-bold rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer transition-colors"
                    >
                      Go
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCustomSelectPopover(null)}
                    className="mt-2 w-full text-[11px] text-gray-400 hover:text-gray-600 cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              )}
            </div>
          )}

          {(selectedPriority !== 'ALL' || selectedOutcome !== 'ALL' || selectedStage !== 'ALL' || selectedCountry !== 'ALL' || selectedProgramme !== 'ALL' || selectedDatePreset !== 'ALL' || serviceTrack !== 'all' || selectedCounselor !== 'ALL') && (
            <button
              onClick={() => {
                startTransition(() => {
                  setSelectedPriority('ALL')
                  setSelectedOutcome('ALL')
                  setSelectedStage('ALL')
                  setSelectedCountry('ALL')
                  setSelectedProgramme('ALL')
                  setSelectedDatePreset('ALL')
                  setServiceTrack(isSapMode ? 'sap_program' : 'all')
                  setCustomStartDate('')
                  setCustomEndDate('')
                  setSelectedCounselor('ALL')
                  setDisplayLimit(100)
                })
                if (typeof window !== 'undefined') {
                  try {
                    sessionStorage.removeItem(LEADS_FILTERS_STORAGE_KEY)
                  } catch {}
                }
                const currentParams = new URLSearchParams(window.location.search)
                currentParams.delete('priority')
                currentParams.delete('outcome')
                currentParams.delete('stage')
                currentParams.delete('country')
                currentParams.delete('programme')
                currentParams.delete('date')
                currentParams.delete('counselor')
                currentParams.delete('service')
                const q = currentParams.toString() ? `?${currentParams.toString()}` : ''
                router.replace(`${basePath}${q}`, { scroll: false })
              }}
              className="text-xs text-blue-600 hover:text-black font-semibold underline cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      </div>

      {/* Main Area */}
      <div className="flex-1 overflow-auto p-8">

        {activeTab === 'enrolled' && (
          <div className="mb-6 bg-gradient-to-r from-emerald-500/10 via-emerald-500/5 to-teal-500/10 border border-emerald-300/80 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-bold shadow-xs shrink-0">
                <GraduationCap size={22} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-emerald-950 flex items-center gap-2">
                  <span>🎓 Confirmed Admissions Archive</span>
                  <span className="text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded-full">
                    {enrolledCount} Enrolled
                  </span>
                </h3>
                <p className="text-xs text-emerald-800 mt-0.5">
                  These leads have finalized admissions and enrollment. They are completely separated from the active calling pipeline.
                </p>
              </div>
            </div>
            <Link
              href="/enrolled"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-semibold shadow-xs transition-all w-fit shrink-0"
            >
              <span>Full Enrolled Portal</span>
              <ArrowRight size={13} />
            </Link>
          </div>
        )}

        {activeTab === 'junk' && (
          <div className="mb-6 bg-gradient-to-r from-red-500/10 via-amber-500/5 to-rose-500/10 border border-red-300/80 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-xl bg-red-600 text-white flex items-center justify-center font-bold shadow-xs shrink-0">
                <Trash2 size={22} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-red-950 flex items-center gap-2">
                  <span>🗑️ Junk &amp; Duplicate Leads Archive</span>
                  <span className="text-[10px] font-semibold bg-red-100 text-red-800 border border-red-300 px-2 py-0.5 rounded-full">
                    {junkCount} Leads
                  </span>
                </h3>
                <p className="text-xs text-red-800 mt-0.5">
                  These leads were marked as junk, invalid, or duplicate. Their priorities and follow-up schedules are cleared to protect active pipeline metrics.
                </p>
              </div>
            </div>
            {canManageLeads(user) && filteredLeads.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  const targetIds = selectedLeadIds.length > 0 ? selectedLeadIds : filteredLeads.map(l => l.id)
                  if (!confirm(`Revive ${targetIds.length} junk lead(s) back to active pipeline (Stage = 'New')?`)) return
                  setBulkProcessing(true)
                  try {
                    const { error } = await supabase
                      .from('leads')
                      .update({ stage: 'New' })
                      .in('id', targetIds)
                    if (error) throw error

                    // Audit trail log
                    await supabase.from('activities').insert(
                      targetIds.map(id => ({
                        lead_id: id,
                        type: 'STAGE_CHANGE',
                        title: 'Lead Revived from Junk',
                        description: `Lead revived from Junk/duplicate back to 'New' pipeline by ${user?.name || 'User'}`,
                        created_by: user?.id,
                        created_at: new Date().toISOString()
                      }))
                    )

                    setLeads(prev => prev.map(l => targetIds.includes(l.id) ? { ...l, stage: 'New' } : l))
                    setSelectedLeadIds([])
                    alert(`Successfully revived ${targetIds.length} lead(s) to 'New'!`)
                  } catch (err: any) {
                    alert(`Failed to revive leads: ${err.message}`)
                  } finally {
                    setBulkProcessing(false)
                  }
                }}
                disabled={bulkProcessing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-700 hover:bg-red-800 text-white rounded-xl text-xs font-semibold shadow-xs transition-all w-fit shrink-0 cursor-pointer"
              >
                <Sparkles size={13} />
                <span>
                  {selectedLeadIds.length > 0
                    ? `Revive Selected (${selectedLeadIds.length}) to 'New'`
                    : `Revive All (${filteredLeads.length}) to 'New'`}
                </span>
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex justify-center mt-20">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-black"></div>
          </div>
        ) : view === 'list' ? (
          /* List View */
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            {/* ─── Always-Visible Bulk Selection & Assignment Header Bar ─── */}
            <div className="px-5 py-3 bg-gradient-to-r from-gray-50 via-blue-50/40 to-gray-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                {/* Master Select All Checkbox Button */}
                <button
                  type="button"
                  onClick={toggleSelectAllLeads}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 border cursor-pointer ${
                    selectedLeadIds.length === filteredLeads.length && filteredLeads.length > 0
                      ? 'bg-blue-600 text-white border-blue-700 shadow-xs'
                      : selectedLeadIds.length > 0
                      ? 'bg-blue-50 text-blue-900 border-blue-300'
                      : 'bg-white text-gray-800 border-gray-300 hover:bg-gray-100 shadow-2xs'
                  }`}
                  title="Click to select or deselect all filtered leads"
                >
                  <CheckSquare size={14} className={selectedLeadIds.length > 0 ? 'text-blue-500' : 'text-gray-400'} />
                  <span>
                    {selectedLeadIds.length === filteredLeads.length && filteredLeads.length > 0
                      ? `Deselect All (${filteredLeads.length})`
                      : selectedLeadIds.length > 0
                      ? `Selected (${selectedLeadIds.length}/${filteredLeads.length})`
                      : `Select All (${filteredLeads.length} leads)`}
                  </span>
                </button>

                {/* ⚡ Custom Select N — inline in the bulk bar */}
                {canManageLeads(user) && filteredLeads.length > 0 && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowCustomSelectPopover(v => v === 'table' ? null : 'table')}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 border cursor-pointer bg-white text-gray-700 border-gray-300 hover:bg-gray-50 shadow-2xs"
                      title="Select a custom number of leads from the top"
                    >
                      ⚡ Custom
                      <span className="text-gray-400 text-[9px]">▾</span>
                    </button>
                    {showCustomSelectPopover === 'table' && (
                      <div className="absolute left-0 top-full mt-1.5 z-50 bg-white border border-gray-200 rounded-xl shadow-xl p-3 w-56">
                        <p className="text-[11px] font-bold text-gray-700 mb-2">Select top N leads</p>
                        <div className="flex flex-wrap gap-1.5 mb-3">
                          {[10, 20, 30, 50].filter(n => n <= filteredLeads.length).map(n => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => selectTopN(n)}
                              className="px-3 py-1 text-xs font-bold rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 cursor-pointer transition-colors"
                            >
                              Top {n}
                            </button>
                          ))}
                          <button
                            type="button"
                            onClick={() => selectTopN(filteredLeads.length)}
                            className="px-3 py-1 text-xs font-bold rounded-lg bg-gray-100 text-gray-700 border border-gray-300 hover:bg-gray-200 cursor-pointer transition-colors"
                          >
                            All {filteredLeads.length}
                          </button>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={1}
                            max={filteredLeads.length}
                            placeholder={`1–${filteredLeads.length}`}
                            value={customSelectInput}
                            onChange={e => setCustomSelectInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                const n = parseInt(customSelectInput, 10)
                                if (!isNaN(n) && n > 0) selectTopN(Math.min(n, filteredLeads.length))
                              }
                            }}
                            className="flex-1 text-xs border border-gray-300 rounded-lg px-2 py-1 outline-none focus:ring-2 focus:ring-blue-400"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const n = parseInt(customSelectInput, 10)
                              if (!isNaN(n) && n > 0) selectTopN(Math.min(n, filteredLeads.length))
                            }}
                            className="px-2.5 py-1 text-xs font-bold rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                          >
                            Go
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowCustomSelectPopover(null)}
                          className="mt-2 w-full text-[11px] text-gray-400 hover:text-gray-600 cursor-pointer"
                        >
                          Close
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {selectedLeadIds.length > 0 && (
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-900 border border-blue-200 animate-in fade-in">
                    ✓ {selectedLeadIds.length} selected
                  </span>
                )}

                {selectedLeadIds.length > 0 && selectedLeadIds.length < filteredLeads.length && (
                  <button
                    type="button"
                    onClick={() => setSelectedLeadIds(filteredLeads.map(l => l.id))}
                    className="text-xs text-blue-700 hover:text-blue-900 font-semibold underline cursor-pointer"
                  >
                    Select all {filteredLeads.length}
                  </button>
                )}

                {selectedLeadIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedLeadIds([])}
                    className="text-xs text-gray-500 hover:text-black font-medium cursor-pointer"
                  >
                    Clear selection
                  </button>
                )}

                {selectedLeadIds.length > 0 && (
                  <div className="flex items-center gap-1.5 border-l border-gray-200 pl-3">
                    <span className="text-xs font-semibold text-gray-600">Priority:</span>
                    <select
                      onChange={(e) => {
                        if (e.target.value) {
                          handleBulkUpdatePriority(e.target.value)
                          e.target.value = ''
                        }
                      }}
                      className="text-xs font-semibold text-gray-800 bg-white border border-gray-300 rounded-lg px-2 py-1 outline-none cursor-pointer shadow-2xs hover:bg-gray-50"
                      defaultValue=""
                    >
                      <option value="" disabled>Set Priority ({selectedLeadIds.length})...</option>
                      <option value="Hot">🔥 Hot</option>
                      <option value="Warm">☀️ Warm</option>
                      <option value="Cold">❄️ Cold</option>
                      <option value="UNSET">⚪ Unset</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Bulk Reassign to Counselor (Always visible for TL & Admin) */}
              {canManageLeads(user) && (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold text-gray-700 flex items-center gap-1">
                    <Users size={13} className="text-blue-600" />
                    Assign {selectedLeadIds.length > 0 ? `(${selectedLeadIds.length})` : ''} to:
                  </span>

                  <select
                    value={bulkTargetCounselor}
                    onChange={e => setBulkTargetCounselor(e.target.value)}
                    className="text-xs font-semibold text-gray-900 bg-white border border-gray-300 rounded-lg px-2.5 py-1.5 outline-none focus:ring-2 focus:ring-black cursor-pointer shadow-2xs"
                  >
                    <option value="">Choose Counselor...</option>
                    {isManager(user) && (
                      <option value="unassigned">⚪ Unassigned Pool</option>
                    )}
                    {isTeamLeader(user) && (
                      <option value={user.id}>👑 My Allocated Pool ({user.name || 'Me'})</option>
                    )}
                    {counselorBulkOptions}
                  </select>

                  <button
                    type="button"
                    disabled={bulkProcessing}
                    onClick={() => {
                      if (selectedLeadIds.length === 0) {
                        const allIds = filteredLeads.map(l => l.id)
                        setSelectedLeadIds(allIds)
                        if (!bulkTargetCounselor) {
                          alert(`Selected all ${allIds.length} leads! Now choose a counselor from the dropdown and click Assign.`)
                          return
                        }
                        handleBulkReassignLeads(allIds)
                        return
                      }
                      if (!bulkTargetCounselor) {
                        alert('Please choose a counselor from the dropdown to assign the selected leads.')
                        return
                      }
                      handleBulkReassignLeads()
                    }}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs cursor-pointer ${
                      selectedLeadIds.length > 0 && bulkTargetCounselor
                        ? 'bg-blue-600 hover:bg-blue-700 text-white'
                        : selectedLeadIds.length > 0
                        ? 'bg-black hover:bg-gray-800 text-white'
                        : 'bg-black hover:bg-gray-800 text-white'
                    }`}
                  >
                    <ArrowRight size={13} />
                    <span>
                      {selectedLeadIds.length > 0
                        ? `Assign (${selectedLeadIds.length})`
                        : `Assign All (${filteredLeads.length})`}
                    </span>
                  </button>
                </div>
              )}
            </div>

            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  <th className="w-12 px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={filteredLeads.length > 0 && selectedLeadIds.length === filteredLeads.length}
                      ref={input => {
                        if (input) {
                          input.indeterminate = selectedLeadIds.length > 0 && selectedLeadIds.length < filteredLeads.length
                        }
                      }}
                      onChange={toggleSelectAllLeads}
                      className="w-4 h-4 rounded text-blue-600 focus:ring-0 cursor-pointer"
                      title="Select all filtered leads"
                    />
                  </th>
                  <th className="px-6 py-3 font-medium text-gray-500">Name & Source</th>
                  <th className="px-6 py-3 font-medium text-gray-500">Priority / Temp</th>
                  <th className="px-6 py-3 font-medium text-gray-500">Contact</th>
                  <th className="px-6 py-3 font-medium text-gray-500">Last Call & Outcome</th>
                  <th className="px-6 py-3 font-medium text-gray-500">Assigned To</th>
                  <th className="px-6 py-3 font-medium text-gray-500">Stage</th>
                  <th className="px-6 py-3 font-medium text-gray-500">Added</th>
                  <th className="px-6 py-3"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleLeads.map((lead) => {
                  const isSelected = selectedLeadIds.includes(lead.id)
                  return (
                    <tr
                      key={lead.id}
                      className={`transition-colors group ${
                        isSelected ? 'bg-blue-50/50 hover:bg-blue-50/70' : 'hover:bg-gray-50'
                      }`}
                    >
                      <td className="w-12 px-4 py-4 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectLead(lead.id)}
                          className="w-4 h-4 rounded text-blue-600 focus:ring-0 cursor-pointer"
                        />
                      </td>
                      <td className="px-6 py-4 font-medium text-gray-900">
                      <div className="flex flex-col">
                        <Link href={`/leads/${lead.id}`} className="hover:underline font-semibold text-gray-900 leading-tight">
                          {lead.name}
                        </Link>
                        <div className="flex items-center gap-1.5 flex-wrap mt-1">
                          {/* Service Track Tag */}
                          {getLeadServiceType(lead) === 'sap_program' ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200 shadow-2xs">
                              💼 {detectSapSubProgram(lead) || 'SAP Program'}
                            </span>
                          ) : getLeadServiceType(lead) === 'visa_process' ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 shadow-2xs">
                              🛂 Visa Process
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 shadow-2xs">
                              🎓 Study Abroad
                            </span>
                          )}

                          {/* Visa Specific Info Chips */}
                          {getLeadServiceType(lead) === 'visa_process' && (
                            <>
                              {(lead.metadata?.campaign_answers?.['SEVIS I-901 Fee Paid?'] || lead.metadata?.['have_you_paid_your_sevis_i-901_fee?']) && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  SEVIS: {lead.metadata?.campaign_answers?.['SEVIS I-901 Fee Paid?'] || lead.metadata?.['have_you_paid_your_sevis_i-901_fee?']}
                                </span>
                              )}
                              {(lead.metadata?.campaign_answers?.['I-20 Received From US University?'] || lead.metadata?.['have_you_received_your_i-20_from_a_us_university?']) && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-800 border border-purple-200">
                                  I-20: {lead.metadata?.campaign_answers?.['I-20 Received From US University?'] || lead.metadata?.['have_you_received_your_i-20_from_a_us_university?']}
                                </span>
                              )}
                            </>
                          )}

                          {(lead.country || lead.phone) && formatCountryBadge(lead.country, lead.phone) && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 shadow-2xs">
                              {formatCountryBadge(lead.country, lead.phone)}
                            </span>
                          )}
                          {(lead.course || lead.programme_level) && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-purple-50 text-purple-700 border border-purple-200 shadow-2xs">
                              🎓 {lead.course || lead.programme_level}
                            </span>
                          )}
                          {lead.metadata?.campus_mode && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 shadow-2xs">
                              {String(lead.metadata.campus_mode).toLowerCase().includes('campus') ? '🏛️ On Campus' :
                               String(lead.metadata.campus_mode).toLowerCase().includes('online') ? '💻 Online' :
                               '🌐 ' + lead.metadata.campus_mode}
                            </span>
                          )}
                          {lead.source && (
                            <span className="text-[11px] text-gray-500 font-medium">
                              via {lead.source}
                            </span>
                          )}
                          {/* Assigned Date Chip */}
                          {(() => {
                            const assignInfo = formatAssignedDate(lead)
                            if (!assignInfo.hasAssigned || !lead.owner_id) return null
                            return (
                              <span 
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 shadow-2xs"
                                title={assignInfo.fullTooltip}
                              >
                                <span>📅 Assigned: {assignInfo.formatted}</span>
                              </span>
                            )
                          })()}
                          {lead.next_follow_up && (() => {
                            const dual = formatDualTime(lead.next_follow_up, lead.phone, lead.country)
                            return (
                              <span 
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-200 shadow-2xs"
                                title={`Scheduled Follow-up: ${dual.badgeText}`}
                              >
                                ⏰ {dual.badgeText}
                              </span>
                            )
                          })()}
                        </div>
                      </div>
                    </td>

                    {/* Inline Priority Dropdown */}
                    <td className="px-6 py-4">
                      <select
                        value={lead.priority || ''}
                        onChange={(e) => handleUpdatePriority(lead.id, e.target.value)}
                        className={`text-xs font-semibold px-2.5 py-1 rounded-lg border outline-none cursor-pointer transition-all shadow-xs ${
                          lead.priority === 'Hot'
                            ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100 focus:ring-2 focus:ring-rose-200'
                            : lead.priority === 'Warm'
                            ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100 focus:ring-2 focus:ring-amber-200'
                            : lead.priority === 'Cold'
                            ? 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 focus:ring-2 focus:ring-blue-200'
                            : 'bg-gray-50 text-gray-500 border-gray-200 hover:bg-gray-100'
                        }`}
                      >
                        <option value="">⚪ Unset</option>
                        <option value="Hot">🔥 Hot</option>
                        <option value="Warm">☀️ Warm</option>
                        <option value="Cold">❄️ Cold</option>
                      </select>
                    </td>

                    <td className="px-6 py-4 text-gray-600">
                      {(() => {
                        const cleanResult = cleanPhoneE164(lead.phone, lead.country)
                        const cleanDestPhone = cleanResult.cleanedE164Phone || String(lead.phone || '').trim()
                        return (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium text-gray-900">{lead.phone}</span>
                            
                            {/* Primary Call Button: Opens dialer & navigates to student profile for notes */}
                            <button
                              type="button"
                              onClick={(e) => handleCallFromLeadRow(e, lead, cleanDestPhone)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer shadow-2xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 active:scale-95"
                              title={`Call ${lead.name} & open profile for notes (${lineConfig.activeLine === 'usa' ? 'USA Line' : lineConfig.activeLine === 'uk' ? 'UK Line' : 'Auto'})`}
                            >
                              <Phone size={11} className="text-emerald-600" />
                              <span>Call</span>
                            </button>

                            {/* Direct Line Selection: UK vs USA Line */}
                            <div className="inline-flex items-center rounded-md border border-gray-200 overflow-hidden text-[10px] bg-white shadow-2xs">
                              <button
                                type="button"
                                onClick={(e) => handleCallFromLeadRow(e, lead, cleanDestPhone, 'uk')}
                                className="px-1.5 py-0.5 hover:bg-blue-50 hover:text-blue-700 text-gray-600 font-semibold border-r border-gray-200 transition-colors cursor-pointer"
                                title="Call using UK Line (+44) & open profile"
                              >
                                🇬🇧 UK
                              </button>
                              <button
                                type="button"
                                onClick={(e) => handleCallFromLeadRow(e, lead, cleanDestPhone, 'usa')}
                                className="px-1.5 py-0.5 hover:bg-emerald-50 hover:text-emerald-700 text-gray-600 font-semibold transition-colors cursor-pointer"
                                title="Call using USA Line (+1) & open profile"
                              >
                                🇺🇸 USA
                              </button>
                            </div>

                            {/* Prominent High Call Count Warning Pill beside phone */}
                            {(lead.attempts || 0) >= 3 && (
                              <span 
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 shadow-2xs animate-pulse"
                                title={`⚠️ Already called ${lead.attempts} times! Avoid repeated calling.`}
                              >
                                <AlertTriangle size={9} className="text-rose-600" />
                                <span>{lead.attempts}x calls</span>
                              </span>
                            )}
                          </div>
                        )
                      })()}
                    </td>
                    
                    {/* Call Outcome & Exact Last Call Date/Time */}
                    <td className="px-6 py-4">
                      {(() => {
                        const callInfo = formatLastCall(lead)
                        return (
                          <Link href={`/leads/${lead.id}`} className="group block" title={callInfo.fullTooltip}>
                            <div className="flex flex-col gap-1 items-start">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {lead.last_call_outcome === 'Connected' ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 group-hover:bg-emerald-100 transition-colors shadow-2xs">
                                    <PhoneCall size={12} className="text-emerald-600" />
                                    <span>Connected</span>
                                  </span>
                                ) : lead.last_call_outcome === 'Ringing' ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 group-hover:bg-amber-100 transition-colors shadow-2xs">
                                    <span>🔔 Ringing</span>
                                  </span>
                                ) : (lead.last_call_outcome === 'Call back' || lead.last_call_outcome === 'Callback') ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200 group-hover:bg-purple-100 transition-colors shadow-2xs">
                                    <PhoneCall size={12} className="text-purple-600" />
                                    <span>Call Back</span>
                                  </span>
                                ) : (lead.last_call_outcome === 'Not Connected' || lead.last_call_outcome === 'Not connected') ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-orange-50 text-orange-700 border border-orange-200 group-hover:bg-orange-100 transition-colors shadow-2xs">
                                    <PhoneOff size={12} className="text-orange-600" />
                                    <span>Not Connected</span>
                                  </span>
                                ) : lead.last_call_outcome === 'No Answer' ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 group-hover:bg-rose-100 transition-colors shadow-2xs">
                                    <PhoneOff size={12} className="text-rose-600" />
                                    <span>No Answer</span>
                                  </span>
                                ) : lead.last_call_outcome === 'Busy' ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 group-hover:bg-amber-100 transition-colors shadow-2xs">
                                    <XCircle size={12} className="text-amber-600" />
                                    <span>Busy</span>
                                  </span>
                                ) : lead.last_call_outcome === 'Wrong Num' || lead.last_call_outcome === 'Wrong Number' ? (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-gray-100 text-gray-700 border border-gray-200 group-hover:bg-gray-200 transition-colors shadow-2xs">
                                    <PhoneForwarded size={12} className="text-gray-500" />
                                    <span>Wrong Num</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 group-hover:bg-blue-100 transition-colors shadow-2xs" title="Pending Call — Counselor has not dialed yet">
                                    <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span>
                                    <span>Pending Call</span>
                                  </span>
                                )}

                                {/* Call Count Badge */}
                                {(() => {
                                  const attempts = lead.attempts || 0
                                  if (attempts === 0) {
                                    return (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-50 text-gray-500 border border-gray-200" title="Total calls: 0 (Not called yet)">
                                        <Phone size={9} className="text-gray-400" />
                                        <span>0 calls</span>
                                      </span>
                                    )
                                  }
                                  if (attempts === 1) {
                                    return (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200" title="Called 1 time">
                                        <PhoneCall size={9} className="text-blue-500" />
                                        <span>1 call</span>
                                      </span>
                                    )
                                  }
                                  if (attempts <= 3) {
                                    return (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200" title={`Called ${attempts} times`}>
                                        <PhoneForwarded size={9} className="text-amber-600" />
                                        <span>{attempts} calls</span>
                                      </span>
                                    )
                                  }
                                  return (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-extrabold bg-rose-50 text-rose-700 border border-rose-300 shadow-2xs" title={`⚠️ Warning: Already called ${attempts} times! Avoid repeated calling.`}>
                                      <AlertTriangle size={9} className="text-rose-600" />
                                      <span>⚠️ {attempts} calls</span>
                                    </span>
                                  )
                                })()}
                              </div>

                              {callInfo.hasCall ? (
                                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-600 group-hover:text-blue-600 transition-colors">
                                  <Clock size={11} className="text-gray-400 group-hover:text-blue-500 shrink-0" />
                                  <span className="font-semibold text-gray-800 group-hover:text-blue-700">{callInfo.formatted}</span>
                                  <span className="text-[10px] text-gray-400 font-normal">({callInfo.relative})</span>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1 text-[10px] text-gray-400 italic">
                                  <Clock size={10} className="text-gray-300 shrink-0" />
                                  <span>Not called yet</span>
                                </div>
                              )}
                            </div>
                          </Link>
                        )
                      })()}
                    </td>
                    
                    {/* Owner / Reassign Inline */}
                    <td className="px-6 py-4">
                      {canManageLeads(user) ? (
                        <div className="relative inline-block" onClick={(e) => e.stopPropagation()}>
                          <select
                            value={lead.owner_id || ''}
                            disabled={reassigningId === lead.id}
                            onChange={(e) => handleReassignLead(lead.id, e.target.value)}
                            title="Click to reassign to any counselor"
                            className={`text-xs font-semibold px-2.5 py-1 rounded-md border outline-none cursor-pointer transition-all shadow-2xs ${
                              reassigningId === lead.id
                                ? 'opacity-50 cursor-wait bg-gray-100 text-gray-400 border-gray-200'
                                : lead.owner_id
                                ? 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100/80 hover:border-blue-300 focus:ring-2 focus:ring-blue-200'
                                : 'bg-gray-100 text-gray-600 border-gray-200 hover:bg-gray-200 focus:ring-2 focus:ring-gray-300'
                            }`}
                          >
                            {isManager(user) && (
                              <option value="">⚪ Unassigned</option>
                            )}

                            {isTeamLeader(user) && (
                              <option value={user.id}>
                                👑 My Pool ({user.name || 'Me'})
                              </option>
                            )}

                            {lead.owner_id &&
                              lead.owner_id !== user.id &&
                              !assignableCounselors.some(c => c.id === lead.owner_id) && (
                                <option value={lead.owner_id}>
                                  👤 {lead.owner?.name || 'Current Owner'}
                                </option>
                            )}

                            {counselorSelectOptions}
                          </select>
                        </div>
                      ) : (
                        lead.owner?.name ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-500"></span>
                            {lead.owner.name}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs text-gray-400 bg-gray-100">
                            Unassigned
                          </span>
                        )
                      )}

                      {/* Assigned Date & Time */}
                      {(() => {
                        const assignInfo = formatAssignedDate(lead)
                        if (!assignInfo.hasAssigned || !lead.owner_id) return null
                        return (
                          <div 
                            className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-700 mt-1"
                            title={assignInfo.fullTooltip}
                          >
                            <Calendar size={10} className="text-indigo-500 shrink-0" />
                            <span>Assigned: <strong>{assignInfo.formatted}</strong></span>
                          </div>
                        )
                      })()}
                    </td>

                    {/* Stage Name Column (Interactive Inline Dropdown) */}
                    <td className="px-6 py-4">
                      <div className="relative inline-block" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={lead.stage || 'New'}
                          disabled={updatingStageId === lead.id}
                          onChange={(e) => handleUpdateLeadStage(lead.id, e.target.value)}
                          title="Click to update pipeline stage"
                          className={`text-xs font-semibold px-2.5 py-1 rounded-md border outline-none cursor-pointer transition-all shadow-2xs ${
                            updatingStageId === lead.id
                              ? 'opacity-50 cursor-wait bg-gray-100 text-gray-400 border-gray-200'
                              : getStageBadgeClass(lead.stage)
                          }`}
                        >
                          {stages.map(s => (
                            <option key={s} value={s} className="bg-white text-gray-900 font-medium">
                              {s}
                            </option>
                          ))}
                          {lead.stage && !stages.includes(lead.stage) && (
                            <option value={lead.stage} className="bg-white text-gray-900 font-medium">
                              {lead.stage}
                            </option>
                          )}
                        </select>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-gray-500 text-xs">
                      <div>Added: {new Date(lead.created_at).toLocaleDateString()}</div>
                      {(() => {
                        const assignInfo = formatAssignedDate(lead)
                        if (!assignInfo.hasAssigned || !lead.owner_id) return null
                        return (
                          <div className="text-[10px] text-indigo-600 font-semibold mt-0.5" title={assignInfo.fullTooltip}>
                            Assigned: {assignInfo.formatted}
                          </div>
                        )
                      })()}
                    </td>
                    <td className="px-6 py-4 text-right">
                      <Link href={`/leads/${lead.id}`} className="text-gray-400 hover:text-black opacity-0 group-hover:opacity-100 transition-all inline-flex items-center gap-1 text-xs font-medium">
                        View <ArrowRight size={14} />
                      </Link>
                    </td>
                  </tr>
                )
              })}
              </tbody>
            </table>
            {filteredLeads.length > displayLimit && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-6 py-3.5 bg-gray-50/90 border-t border-gray-200">
                <span className="text-xs text-gray-500 font-medium">
                  Showing first <strong className="text-gray-900">{visibleLeads.length}</strong> of <strong className="text-gray-900">{filteredLeads.length}</strong> filtered leads
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDisplayLimit(prev => prev + 100)}
                    className="px-3.5 py-1.5 bg-white border border-gray-300 text-gray-800 hover:bg-gray-100 rounded-lg text-xs font-semibold shadow-2xs transition-all cursor-pointer"
                  >
                    Load Next 100 Leads
                  </button>
                  <button
                    type="button"
                    onClick={() => setDisplayLimit(filteredLeads.length)}
                    className="px-3.5 py-1.5 bg-black hover:bg-gray-800 text-white rounded-lg text-xs font-semibold shadow-2xs transition-all cursor-pointer"
                  >
                    Show All ({filteredLeads.length})
                  </button>
                </div>
              </div>
            )}
            {filteredLeads.length === 0 && (
              <div className="text-center py-16 text-gray-500 text-sm">
                No leads match the selected filter.
              </div>
            )}
          </div>
        ) : (
          /* Kanban Board View */
          <div className="flex gap-6 overflow-x-auto pb-4 h-full">
            {stages
              .filter(stage => activeTab !== 'active' || stage !== 'Enrolled')
              .map(stage => {
              const stageLeads = leadsByStage[stage] || []
              if (stageLeads.length === 0) return null
              return (
                <div key={stage} className="w-80 shrink-0 flex flex-col">
                  <div className="flex items-center justify-between mb-3 px-1">
                    <h3 className="font-semibold text-gray-900 text-sm">{stage}</h3>
                    <span className="bg-gray-100 text-gray-600 text-xs font-medium px-2 py-0.5 rounded-full">
                      {stageLeads.length}
                    </span>
                  </div>
                  <div className="flex flex-col gap-3">
                    {stageLeads.map(lead => (
                      <Link 
                        href={`/leads/${lead.id}`} 
                        key={lead.id} 
                        className="bg-white border border-gray-200 p-4 rounded-xl shadow-sm hover:shadow-md transition-all cursor-pointer group"
                      >
                        <div className="flex justify-between items-start mb-2">
                          <h4 className="font-medium text-gray-900 text-sm group-hover:text-blue-600 transition-colors">
                            {lead.name}
                          </h4>
                          {lead.priority && (
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                              lead.priority === 'Hot'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : lead.priority === 'Warm'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : lead.priority === 'Cold'
                                ? 'bg-blue-50 text-blue-700 border-blue-200'
                                : 'bg-gray-50 text-gray-700 border-gray-200'
                            }`}>
                              {lead.priority === 'Hot' ? '🔥 Hot' : lead.priority === 'Warm' ? '☀️ Warm' : lead.priority === 'Cold' ? '❄️ Cold' : lead.priority}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-xs text-gray-500 font-medium">{lead.phone}</p>
                          {(() => {
                            const cleanDestPhone = cleanPhoneE164(lead.phone, lead.country).cleanedE164Phone || String(lead.phone || '').trim()
                            return (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={(e) => handleCallFromLeadRow(e, lead, cleanDestPhone, 'uk')}
                                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 transition-colors cursor-pointer"
                                  title="Call using UK Line (+44) & open profile"
                                >
                                  🇬🇧 UK
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => handleCallFromLeadRow(e, lead, cleanDestPhone, 'usa')}
                                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 transition-colors cursor-pointer"
                                  title="Call using USA Line (+1) & open profile"
                                >
                                  🇺🇸 USA
                                </button>
                              </div>
                            )
                          })()}
                        </div>
                        <div className="flex justify-between items-center pt-2 border-t border-gray-100 text-[10px]">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {/* Service Track Tag */}
                            {getLeadServiceType(lead) === 'sap_program' ? (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded font-bold text-[10px] bg-teal-50 text-teal-800 border border-teal-200">
                                💼 {detectSapSubProgram(lead) || 'SAP'}
                              </span>
                            ) : getLeadServiceType(lead) === 'visa_process' ? (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded font-bold text-[10px] bg-indigo-50 text-indigo-700 border border-indigo-200">
                                🛂 Visa
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded font-bold text-[10px] bg-blue-50 text-blue-700 border border-blue-200">
                                🎓 Study
                              </span>
                            )}
                            {(lead.country || lead.phone) && formatCountryBadge(lead.country, lead.phone) && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded font-bold text-[10px] bg-blue-50 text-blue-700 border border-blue-200">
                                {formatCountryBadge(lead.country, lead.phone)}
                              </span>
                            )}
                            {(lead.course || lead.programme_level) && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded font-semibold text-[10px] bg-purple-50 text-purple-700 border border-purple-200">
                                🎓 {lead.course || lead.programme_level}
                              </span>
                            )}
                            {lead.source && <span className="font-medium uppercase tracking-wider text-gray-400">{lead.source}</span>}
                            {lead.last_call_outcome ? (
                              <span className={`px-1.5 py-0.5 rounded font-semibold text-[10px] ${
                                lead.last_call_outcome === 'Connected' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' :
                                lead.last_call_outcome === 'Ringing' ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                                lead.last_call_outcome === 'Call back' ? 'bg-purple-50 text-purple-700 border border-purple-200' :
                                lead.last_call_outcome === 'Not Connected' || lead.last_call_outcome === 'Not connected' ? 'bg-orange-50 text-orange-700 border border-orange-200' :
                                lead.last_call_outcome === 'No Answer' ? 'bg-rose-50 text-rose-700 border border-rose-200' :
                                lead.last_call_outcome === 'Busy' ? 'bg-amber-50 text-amber-800 border border-amber-200' :
                                'bg-gray-100 text-gray-700 border border-gray-200'
                              }`}>
                                {lead.last_call_outcome}
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded font-bold text-[10px] bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                                Pending Call
                              </span>
                            )}
                            {(() => {
                              const callInfo = formatLastCall(lead)
                              return callInfo.hasCall ? (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-50 text-gray-700 border border-gray-200" title={callInfo.fullTooltip}>
                                  <Clock size={10} className="text-gray-400 shrink-0" />
                                  <span>{callInfo.formatted}</span>
                                </span>
                              ) : null
                            })()}
                          </div>
                          {lead.owner?.name ? (
                            <span className="font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-100 truncate max-w-[120px]">
                              {lead.owner.name}
                            </span>
                          ) : (
                            <span className="text-gray-400">Unassigned</span>
                          )}
                        </div>
                      </Link>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      {/* ─── Floating Bulk Action Pill (Fixed at bottom when leads are selected) ─── */}
      {selectedLeadIds.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-gray-950/95 backdrop-blur-md text-white px-5 py-3 rounded-2xl shadow-2xl border border-gray-700 flex items-center gap-3.5 flex-wrap animate-in slide-in-from-bottom-4 duration-200">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-500 animate-pulse" />
            <span className="text-xs font-bold text-white">
              {selectedLeadIds.length} lead(s) selected
            </span>
          </div>

          <div className="h-4 w-px bg-gray-700 mx-1 hidden sm:block" />

          {selectedLeadIds.length < filteredLeads.length ? (
            <button
              type="button"
              onClick={() => setSelectedLeadIds(filteredLeads.map(l => l.id))}
              className="text-xs text-blue-400 hover:text-blue-300 font-semibold underline cursor-pointer"
            >
              Select all ({filteredLeads.length})
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setSelectedLeadIds([])}
              className="text-xs text-gray-400 hover:text-white font-medium cursor-pointer"
            >
              Deselect all
            </button>
          )}

          {canManageLeads(user) && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-gray-300 font-medium">Assign to:</span>
              <select
                value={bulkTargetCounselor}
                onChange={e => setBulkTargetCounselor(e.target.value)}
                className="text-xs font-semibold text-gray-900 bg-white border border-gray-300 rounded-lg px-2.5 py-1.5 outline-none cursor-pointer"
              >
                <option value="">Select Counselor...</option>
                {isManager(user) && (
                  <option value="unassigned">⚪ Unassigned Pool</option>
                )}
                {isTeamLeader(user) && (
                  <option value={user.id}>👑 My Allocated Pool ({user.name || 'Me'})</option>
                )}
                {assignableCounselors
                  .filter(c => !isTeamLeader(user) || c.id !== user.id)
                  .map(c => (
                    <option key={c.id} value={c.id}>
                      👤 {c.name}
                    </option>
                  ))}
              </select>

              <button
                type="button"
                disabled={!bulkTargetCounselor || bulkProcessing}
                onClick={() => handleBulkReassignLeads()}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition-all disabled:opacity-50 cursor-pointer shadow-xs"
              >
                Confirm Move ({selectedLeadIds.length})
              </button>

              <div className="h-4 w-px bg-gray-700 mx-0.5 hidden sm:block" />

              <button
                type="button"
                onClick={() => handleExportLeads('xlsx', 'selected')}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-all cursor-pointer shadow-xs flex items-center gap-1.5"
                title="Download selected leads as Excel (.xlsx)"
              >
                <Download size={13} />
                <span>Export ({selectedLeadIds.length})</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setSelectedLeadIds([])}
            className="text-xs text-gray-400 hover:text-white font-medium ml-1 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {exportToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-700 text-white px-4 py-2.5 rounded-xl shadow-lg text-xs font-semibold flex items-center gap-2 animate-in fade-in slide-in-from-bottom-2 duration-200">
          <Check size={14} />
          <span>{exportToast}</span>
        </div>
      )}

      </div>

      {showModal && <AddLeadModal onClose={() => setShowModal(false)} onSuccess={fetchLeads} defaultServiceType={isSapMode ? 'sap_program' : 'study_abroad'} />}
      {showImportModal && <CSVImportModal onClose={() => setShowImportModal(false)} onSuccess={fetchLeads} defaultServiceType={isSapMode ? 'sap_program' : undefined} />}
    </div>
  )
}

export default function LeadsWorkspace({ mode = 'standard' }: { mode?: 'standard' | 'sap' }) {
  return (
    <Suspense fallback={<div className="p-8">Loading...</div>}>
      <LeadsContent mode={mode} />
    </Suspense>
  )
}
