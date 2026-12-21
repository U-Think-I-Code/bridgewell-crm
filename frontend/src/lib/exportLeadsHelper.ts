import * as XLSX from 'xlsx'
import { getLeadLastCallTime } from './lastCallHelper'
import { getLeadAssignedTime } from './assignedDateHelper'
import { getLeadEffectiveCountry } from './countryHelper'
import { getLeadServiceType, detectSapSubProgram } from './leadTypeHelper'

export type ExportFormat = 'xlsx' | 'csv'

function formatExportDate(isoString?: string | null): string {
  if (!isoString) return ''
  const d = new Date(isoString)
  if (isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
}

/**
 * Exports a list of CRM lead objects to a clean Excel (.xlsx) or CSV (.csv) file.
 */
export function exportLeadsToFile(
  leadsToExport: any[],
  format: ExportFormat = 'xlsx',
  filenamePrefix: string = 'bridgewell_leads'
): number {
  if (!leadsToExport || leadsToExport.length === 0) {
    return 0
  }

  const rows = leadsToExport.map((lead, idx) => {
    const lastCallIso = getLeadLastCallTime(lead)
    const assignedIso = lead.owner_id ? getLeadAssignedTime(lead) : null
    const effectiveCountry = getLeadEffectiveCountry(lead) || lead.country || ''
    const sType = getLeadServiceType(lead)
    const serviceLabel = sType === 'sap_program'
      ? (detectSapSubProgram(lead) || 'SAP Program')
      : sType === 'visa_process' ? 'Visa Process' : 'Study Abroad'
    const meta = lead.metadata || {}

    return {
      '#': idx + 1,
      'Student Name': lead.name || '',
      'Phone': lead.phone ? String(lead.phone) : '',
      'Email': lead.email || '',
      'Stage': lead.stage || 'New',
      'Priority': lead.priority || 'Unset',
      'Call Outcome': lead.last_call_outcome || 'Pending Call',
      'Call Attempts': typeof lead.attempts === 'number' ? lead.attempts : 0,
      'Last Call At': formatExportDate(lastCallIso),
      'Last Call Duration': meta.last_call_duration || '',
      'Service Track': serviceLabel,
      'Country': effectiveCountry,
      'Course': lead.course || '',
      'Programme Level': lead.programme_level || '',
      'Source / Campaign': lead.source || '',
      'Assigned Counselor': lead.owner?.name || (lead.owner_id ? 'Assigned' : 'Unassigned'),
      'Assigned At': formatExportDate(assignedIso),
      'Next Follow-up': formatExportDate(lead.next_follow_up),
      'Notes': meta.notes || '',
      'Created At': formatExportDate(lead.created_at),
    }
  })

  const ws = XLSX.utils.json_to_sheet(rows)

  // Set readable column widths for Excel
  ws['!cols'] = [
    { wch: 5 },  // #
    { wch: 24 }, // Student Name
    { wch: 18 }, // Phone
    { wch: 28 }, // Email
    { wch: 18 }, // Stage
    { wch: 10 }, // Priority
    { wch: 16 }, // Call Outcome
    { wch: 13 }, // Call Attempts
    { wch: 22 }, // Last Call At
    { wch: 18 }, // Last Call Duration
    { wch: 15 }, // Service Track
    { wch: 16 }, // Country
    { wch: 26 }, // Course
    { wch: 18 }, // Programme Level
    { wch: 24 }, // Source / Campaign
    { wch: 20 }, // Assigned Counselor
    { wch: 22 }, // Assigned At
    { wch: 22 }, // Next Follow-up
    { wch: 36 }, // Notes
    { wch: 22 }, // Created At
  ]

  const dateStamp = new Date().toISOString().slice(0, 10)
  const safePrefix = filenamePrefix.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase()

  if (format === 'xlsx') {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Leads')
    XLSX.writeFile(wb, `${safePrefix}_${dateStamp}.xlsx`)
  } else {
    const csv = XLSX.utils.sheet_to_csv(ws)
    // Add UTF-8 BOM so Excel handles special characters & emojis cleanly
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${safePrefix}_${dateStamp}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  return rows.length
}
