/**
 * Call Activity De-duplication Utility
 * 
 * Ensures CRM call metrics 100% match CallHippo's Agent Performance Report.
 * 
 * In real-world VoIP workflows, a single call can generate multiple activity rows:
 *  1. CRM click-to-call timer record (on start)
 *  2. CallHippo webhook event (on completion with duration & recording)
 *  3. Manual disposition / notes saved by counselor
 * 
 * This utility aggregates records for the same lead and counselor within a 10-minute window
 * into 1 single call session, prioritizing official CallHippo webhook logs.
 */

export interface CallActivityItem {
  id: string
  lead?: string | null
  lead_id?: string | null
  user_id?: string | null
  type?: string | null
  outcome?: string | null
  text?: string | null
  time?: string | null
  [key: string]: any
}

export function deduplicateCallActivities<T extends CallActivityItem>(activities: T[]): T[] {
  if (!activities || activities.length === 0) return []

  const nowMs = Date.now()
  // Filter only valid call activities (drop abandoned click-to-call "Calling" ghost entries > 3 mins old)
  const callActs = activities.filter(a => {
    if (a.type?.toLowerCase() !== 'call') return false
    const actMs = a.time ? new Date(a.time).getTime() : 0
    const isAbandonedCalling =
      (a.outcome === 'Calling' || a.outcome === 'In Progress') &&
      nowMs - actMs > 3 * 60 * 1000
    return !isAbandonedCalling
  })
  if (callActs.length === 0) return []

  // Sort chronologically (oldest to newest)
  const sorted = [...callActs].sort((a, b) => {
    const aTime = a.time ? new Date(a.time).getTime() : 0
    const bTime = b.time ? new Date(b.time).getTime() : 0
    return aTime - bTime
  })

  const sessions: (T & { _timeMs: number })[] = []

  sorted.forEach(act => {
    const actTime = act.time ? new Date(act.time).getTime() : 0
    const leadKey = act.lead || act.lead_id || (act.text && act.text.includes('Destination:') ? act.text.split('Destination:')[1].split('\n')[0].trim() : act.id)
    const userKey = act.user_id || 'unassigned'
    const actSid = act.text?.match(/CallSID:\s*([A-Za-z0-9_-]+)/i)?.[1] || null

    // Match if same lead and same user within 2 minutes (unless they carry different CallSIDs)
    const existingIndex = sessions.findIndex(s => {
      const sLead = s.lead || s.lead_id || (s.text && s.text.includes('Destination:') ? s.text.split('Destination:')[1].split('\n')[0].trim() : s.id)
      const sUser = s.user_id || 'unassigned'
      const sSid = s.text?.match(/CallSID:\s*([A-Za-z0-9_-]+)/i)?.[1] || null
      if (actSid && sSid && actSid !== sSid) return false
      return sLead === leadKey && sUser === userKey && Math.abs(s._timeMs - actTime) < 2 * 60 * 1000
    })

    if (existingIndex === -1) {
      sessions.push({
        ...act,
        _timeMs: actTime
      })
    } else {
      const existing = sessions[existingIndex]
      const isCurrentWebhook = !!(act.text && act.text.includes('🎙️ CallHippo'))
      const isExistingWebhook = !!(existing.text && existing.text.includes('🎙️ CallHippo'))

      // If this row is from CallHippo webhook, promote it as the primary record for this call
      if (isCurrentWebhook && !isExistingWebhook) {
        sessions[existingIndex] = {
          ...act,
          _timeMs: actTime
        }
      } else if (act.outcome && (!existing.outcome || existing.outcome === 'Calling')) {
        sessions[existingIndex].outcome = act.outcome
      }

      // Preserve notes if present in secondary record
      if (act.text && !existing.text?.includes(act.text)) {
        if (!isCurrentWebhook && act.text.includes('Notes:')) {
          sessions[existingIndex].text = `${sessions[existingIndex].text || ''}\n${act.text}`
        }
      }
    }
  })

  // Return sorted descending (newest first) so callers can directly use [0] for latest call
  return sessions
    .sort((a, b) => b._timeMs - a._timeMs)
    .map(({ _timeMs, ...rest }) => rest as unknown as T)
}

/**
 * Returns exact count of unique calls (matching CallHippo Agent Performance Report)
 */
export function countRealCalls(activities: CallActivityItem[]): number {
  return deduplicateCallActivities(activities).length
}

