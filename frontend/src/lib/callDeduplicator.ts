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

export function isVerifiedCallHippoActivity(act: CallActivityItem): boolean {
  if (!act || act.type?.toLowerCase() !== 'call') return false
  const outcome = (act.outcome || '').trim()
  if (outcome === 'Calling' || outcome === 'In Progress') return false

  const text = act.text || ''
  // Reject CRM UI timer / manual button logs that did not originate from CallHippo
  if (
    text.startsWith('Call logged') ||
    text.startsWith('Call outcome marked') ||
    text.includes('Calling via CallHippo') ||
    text.includes('📞 CallHippo Call [')
  ) {
    return false
  }

  // Accept ONLY official CallHippo records carrying a CallSID or the CallHippo sync/webhook header
  return /\bCallSID:\s*[A-Za-z0-9_-]+/i.test(text) || text.includes('🎙️ CallHippo Call Logged')
}

function extractCallSid(text?: string | null): string | null {
  if (!text) return null
  return text.match(/\bCallSID:\s*([A-Za-z0-9_-]+)/i)?.[1] || null
}

export function deduplicateCallActivities<T extends CallActivityItem>(activities: T[]): T[] {
  if (!activities || activities.length === 0) return []

  // Keep ONLY verified CallHippo call records (never count manual CRM clicks or UI timers)
  const callActs = activities.filter(isVerifiedCallHippoActivity)
  if (callActs.length === 0) return []

  // Sort chronologically (oldest to newest), prioritizing CallSID-backed records
  const sorted = [...callActs].sort((a, b) => {
    const aTime = a.time ? new Date(a.time).getTime() : 0
    const bTime = b.time ? new Date(b.time).getTime() : 0
    if (aTime !== bTime) return aTime - bTime
    const aHasSid = extractCallSid(a.text) ? 1 : 0
    const bHasSid = extractCallSid(b.text) ? 1 : 0
    return bHasSid - aHasSid
  })

  const sessions: (T & { _timeMs: number })[] = []
  const seenSids = new Set<string>()

  sorted.forEach(act => {
    const actTime = act.time ? new Date(act.time).getTime() : 0
    const leadKey =
      act.lead ||
      act.lead_id ||
      (act.text && act.text.includes('Destination:')
        ? act.text.split('Destination:')[1].split('\n')[0].trim()
        : act.id)
    const userKey = act.user_id || 'unassigned'
    const actSid = extractCallSid(act.text)

    // Strict 1:1 CallSID uniqueness
    if (actSid) {
      if (seenSids.has(actSid)) return
      seenSids.add(actSid)
    }

    // Match duplicate records:
    // 1. Exact same CallSID never reaches here.
    // 2. If one lacks CallSID (e.g. delayed un-SID webhook with "Agent: Counselor"),
    //    merge with same lead within 15 minutes even if user_id differed.
    // 3. Otherwise match same lead + same user within 2 minutes if neither has conflicting CallSIDs.
    const existingIndex = sessions.findIndex(s => {
      const sLead =
        s.lead ||
        s.lead_id ||
        (s.text && s.text.includes('Destination:')
          ? s.text.split('Destination:')[1].split('\n')[0].trim()
          : s.id)
      if (sLead !== leadKey) return false

      const sSid = extractCallSid(s.text)
      if (actSid && sSid && actSid !== sSid) return false

      const timeDiff = Math.abs(s._timeMs - actTime)
      if ((!actSid || !sSid) && timeDiff <= 15 * 60 * 1000) {
        return true
      }

      const sUser = s.user_id || 'unassigned'
      return sUser === userKey && timeDiff < 2 * 60 * 1000
    })

    if (existingIndex === -1) {
      sessions.push({
        ...act,
        _timeMs: actTime,
      })
    } else {
      const existing = sessions[existingIndex]
      const existingSid = extractCallSid(existing.text)

      // Prefer the CallSID-verified CallHippo record over any un-SID'd webhook/fallback row
      if (actSid && !existingSid) {
        sessions[existingIndex] = {
          ...act,
          _timeMs: actTime,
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

