import { supabase } from './supabase'
import { sendMetaCrmEvent, extractMetaLeadIdFromMetadata } from './metaConversions'

export interface CallHippoSyncResult {
  success: boolean
  skippedCooldown?: boolean
  totalFetched: number
  alreadySynced: number
  newlyInserted: number
  updatedExisting: number
  unmatchedCount: number
  harrySyncedCount: number
  errors: string[]
}

let lastSyncTimestampMs = 0
let inFlightSyncPromise: Promise<CallHippoSyncResult> | null = null
const SYNC_COOLDOWN_MS = 18 * 1000 // 18s cooldown across Vercel instances for live sync

async function resolveCallHippoConfig(): Promise<{
  apiToken: string
  adminUserId: string | null
  adminMeta: Record<string, any>
}> {
  let envToken =
    process.env.CALLHIPPO_API_TOKEN ||
    process.env.NEXT_PUBLIC_CALLHIPPO_API_TOKEN ||
    ''

  let adminUserId: string | null = null
  let adminMeta: Record<string, any> = {}

  try {
    const { data: managers } = await supabase
      .from('users')
      .select('id, email, role, languages')
      .eq('role', 'manager')
      .limit(5)

    const primaryAdmin =
      (managers || []).find(m => m.email === 'admin@bridgewell.com') ||
      (managers || [])[0]

    if (primaryAdmin) {
      adminUserId = primaryAdmin.id
      if (primaryAdmin.languages) {
        try {
          const parsed = JSON.parse(primaryAdmin.languages)
          if (parsed && typeof parsed === 'object') {
            adminMeta = parsed
          }
        } catch {}
      }
      if (!envToken && typeof adminMeta.callhippo_api_token === 'string') {
        envToken = adminMeta.callhippo_api_token.trim()
      }
    }
  } catch {}

  return {
    apiToken: envToken,
    adminUserId,
    adminMeta,
  }
}

function formatDateYYYYMMDD_IST(date: Date): string {
  // Format date in Asia/Kolkata (YYYY/MM/DD) as expected by CallHippo activityfeed API
  const istStr = date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) // YYYY-MM-DD
  return istStr.replace(/-/g, '/')
}

function formatCallDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0s (Not Answered)'
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  if (mins === 0) return `${secs}s`
  if (secs === 0) return `${mins}m`
  return `${mins}m ${secs}s`
}

function parseDurationHMS(hms?: string | null): number {
  if (!hms || typeof hms !== 'string') return 0
  const parts = hms.trim().split(':').map(n => parseInt(n, 10))
  if (parts.some(isNaN)) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] || 0
}

function parseCallTimestamp(c: any): Date {
  if (c.callHangupTime) {
    const d = new Date(c.callHangupTime)
    if (!isNaN(d.getTime())) return d
  }
  if (c.callAnswerTime) {
    const d = new Date(c.callAnswerTime)
    if (!isNaN(d.getTime())) return d
  }
  if (c.date && c.time) {
    const d = new Date(`${c.date} ${c.time} GMT+0530`)
    if (!isNaN(d.getTime())) return d
  }
  return new Date()
}

function mapCallHippoOutcome(rawStatus: string, talkSeconds: number): string {
  const s = (rawStatus || '').toLowerCase().trim()
  if (
    s.includes('busy') ||
    s.includes('rejected') ||
    s.includes('declined') ||
    s.includes('failed') ||
    s.includes('cancelled')
  ) {
    return 'Busy'
  }
  if (
    s.includes('no-answer') ||
    s.includes('no answer') ||
    s.includes('missed') ||
    s.includes('unanswered') ||
    s.includes('ring') ||
    s.includes('machine') ||
    s.includes('voicemail') ||
    s.includes('answering')
  ) {
    return 'No Answer'
  }
  if (s.includes('callback') || s.includes('call back')) {
    return 'Call back'
  }
  if (talkSeconds > 0 && (s.includes('complete') || s.includes('answer') || s === '')) {
    return 'Connected'
  }
  return 'No Answer'
}

function getLast10Variants(rawPhone: string): string[] {
  const digitsOnly = (rawPhone || '').replace(/\D/g, '')
  if (!digitsOnly) return []
  const noTrunk = digitsOnly
    .replace(/^440/, '44')
    .replace(/^910/, '91')
    .replace(/^10/, '1')
  const l1 = digitsOnly.slice(-10)
  const l2 = noTrunk.slice(-10)
  const out: string[] = []
  if (l1.length >= 7) out.push(l1)
  if (l2.length >= 7 && l2 !== l1) out.push(l2)
  return out
}

/**
 * Fetches recent calls from CallHippo's REST API (/v1/activityfeed) and backfills
 * any calls missing from CRM `activities` (e.g. when CallHippo webhooks fail to fire
 * for specific virtual numbers like Netherlands +31 lines).
 */
export async function syncCallHippoCalls(options?: {
  force?: boolean
  daysBack?: number
}): Promise<CallHippoSyncResult> {
  const force = !!options?.force
  const nowMs = Date.now()

  if (!force && nowMs - lastSyncTimestampMs < SYNC_COOLDOWN_MS) {
    return {
      success: true,
      skippedCooldown: true,
      totalFetched: 0,
      alreadySynced: 0,
      newlyInserted: 0,
      updatedExisting: 0,
      unmatchedCount: 0,
      harrySyncedCount: 0,
      errors: [],
    }
  }

  if (inFlightSyncPromise) {
    return inFlightSyncPromise
  }

  inFlightSyncPromise = (async (): Promise<CallHippoSyncResult> => {
    const errors: string[] = []
    let totalFetched = 0
    let alreadySynced = 0
    let newlyInserted = 0
    let updatedExisting = 0
    let unmatchedCount = 0
    let harrySyncedCount = 0

    try {
      const { apiToken, adminUserId, adminMeta } = await resolveCallHippoConfig()

      if (!apiToken) {
        return {
          success: false,
          totalFetched: 0,
          alreadySynced: 0,
          newlyInserted: 0,
          updatedExisting: 0,
          unmatchedCount: 0,
          harrySyncedCount: 0,
          errors: ['Missing CallHippo API Token (configure in Settings > CallHippo or Vercel env)'],
        }
      }

      // Cross-container cooldown check (for Vercel serverless instances)
      if (!force && typeof adminMeta.last_callhippo_sync_at === 'number') {
        if (nowMs - adminMeta.last_callhippo_sync_at < SYNC_COOLDOWN_MS) {
          lastSyncTimestampMs = adminMeta.last_callhippo_sync_at
          return {
            success: true,
            skippedCooldown: true,
            totalFetched: 0,
            alreadySynced: 0,
            newlyInserted: 0,
            updatedExisting: 0,
            unmatchedCount: 0,
            harrySyncedCount: 0,
            errors: [],
          }
        }
      }

      if (adminUserId) {
        supabase
          .from('users')
          .update({
            languages: JSON.stringify({
              ...adminMeta,
              designation: adminMeta.designation || 'manager',
              last_callhippo_sync_at: nowMs,
            }),
          })
          .eq('id', adminUserId)
          .then(() => {}, () => {})
      }

      const daysBack = Math.max(1, Math.min(7, options?.daysBack ?? 1))
      const startDateObj = new Date(nowMs - daysBack * 24 * 60 * 60 * 1000)
      const endDateObj = new Date(nowMs + 24 * 60 * 60 * 1000)

      const startDate = formatDateYYYYMMDD_IST(startDateObj)
      const endDate = formatDateYYYYMMDD_IST(endDateObj)

      // 1. Fetch CallHippo call logs across pages with adaptive pageLimit fallback
      // (CallHippo caps limit at 20 when transcription/summary are included; if it ever lowers further, fall back to 10)
      const allCallLogs: any[] = []
      let pageLimit = 20
      let skip = 0
      while (skip < 3000) {
        const res = await fetch('https://web.callhippo.com/v1/activityfeed', {
          method: 'POST',
          headers: {
            apiToken,
            'Content-Type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            skip,
            limit: pageLimit,
            startDate,
            endDate,
            apiToken,
          }),
          cache: 'no-store',
        })

        if (!res.ok) {
          if (res.status === 400 && pageLimit > 10) {
            pageLimit = 10
            continue
          }
          errors.push(`CallHippo API returned ${res.status}`)
          break
        }

        const json = await res.json()
        const logs = json?.data?.callLogs || []
        allCallLogs.push(...logs)
        if (!json?.data?.hasNext || logs.length < pageLimit) break
        skip += logs.length
      }

      totalFetched = allCallLogs.length
      if (totalFetched === 0) {
        lastSyncTimestampMs = Date.now()
        return {
          success: true,
          totalFetched: 0,
          alreadySynced: 0,
          newlyInserted: 0,
          updatedExisting: 0,
          unmatchedCount: 0,
          harrySyncedCount: 0,
          errors,
        }
      }

      // 2. Load CRM users to accurately attribute each call to its actual callerEmail
      const { data: usersData } = await supabase
        .from('users')
        .select('id, name, email, role')

      const emailToUserId = new Map<string, string>()
      const nameToUserId = new Map<string, string>()
      ;(usersData || []).forEach(u => {
        if (u.email) emailToUserId.set(u.email.toLowerCase().trim(), u.id)
        if (u.name) nameToUserId.set(u.name.toLowerCase().trim(), u.id)
      })

      // 3. Batch-lookup matching leads by last-10 phone digits
      const allVariants = new Set<string>()
      for (const c of allCallLogs) {
        const remotePhone = c.callType === 'Incoming' ? c.from : c.to
        getLast10Variants(remotePhone).forEach(v => allVariants.add(v))
      }

      const variantList = Array.from(allVariants)
      const matchedLeadsList: any[] = []
      for (let i = 0; i < variantList.length; i += 25) {
        const chunk = variantList.slice(i, i + 25)
        const orExpr = chunk.map(v => `phone.ilike.%${v}%`).join(',')
        const { data: leadsChunk } = await supabase
          .from('leads')
          .select('id, name, email, phone, country, attempts, stage, priority, owner_id, metadata')
          .or(orExpr)
        if (leadsChunk) matchedLeadsList.push(...leadsChunk)
      }

      const phoneVariantToLead = new Map<string, any>()
      for (const l of matchedLeadsList) {
        getLast10Variants(l.phone || '').forEach(v => {
          if (!phoneVariantToLead.has(v)) {
            phoneVariantToLead.set(v, l)
          }
        })
      }

      // 4. Load ALL recent call activities in window (paginated in 1000-row batches to bypass PostgREST cap)
      const actsSinceIso = new Date(nowMs - (daysBack + 1) * 24 * 60 * 60 * 1000).toISOString()
      const existingActs: any[] = []
      for (let offset = 0; offset < 5000; offset += 1000) {
        const { data: actBatch } = await supabase
          .from('activities')
          .select('id, lead, user_id, outcome, text, time')
          .eq('type', 'call')
          .gte('time', actsSinceIso)
          .order('time', { ascending: false })
          .range(offset, offset + 999)
        if (!actBatch || actBatch.length === 0) break
        existingActs.push(...actBatch)
        if (actBatch.length < 1000) break
      }

      const existingActBySid = new Map<
        string,
        { id: string; outcome: string | null; text: string; user_id: string | null; lead: string | null }
      >()
      const actsByLead = new Map<
        string,
        Array<{ id: string; user_id: string | null; outcome: string | null; timeMs: number; text: string }>
      >()
      const unmatchedActs: Array<{ id: string; user_id: string | null; outcome: string | null; timeMs: number; text: string }> = []

      for (const act of existingActs || []) {
        const sidMatch = (act.text || '').match(/CallSID:\s*([A-Za-z0-9_-]+)/i)
        if (sidMatch?.[1] && !existingActBySid.has(sidMatch[1])) {
          existingActBySid.set(sidMatch[1], {
            id: act.id,
            outcome: act.outcome || null,
            text: act.text || '',
            user_id: act.user_id || null,
            lead: act.lead || null,
          })
        }

        const entry = {
          id: act.id,
          user_id: act.user_id || null,
          outcome: act.outcome || null,
          timeMs: act.time ? new Date(act.time).getTime() : 0,
          text: act.text || '',
        }

        if (act.lead) {
          if (!actsByLead.has(act.lead)) actsByLead.set(act.lead, [])
          actsByLead.get(act.lead)!.push(entry)
        } else {
          unmatchedActs.push(entry)
        }
      }

      // 5. Process calls oldest -> newest so lead `attempts` & `last_call_at` progress chronologically
      const chronological = [...allCallLogs].sort(
        (a, b) => parseCallTimestamp(a).getTime() - parseCallTimestamp(b).getTime()
      )

      const leadMutationState = new Map<string, any>()

      for (const c of chronological) {
        const rawStatus = String(c.callStatus || '').trim()
        const statusLower = rawStatus.toLowerCase()
        // Skip active/ringing calls that have not finished yet (CallHippo temporarily shows No Answer + hangupBy '-')
        if (
          !c.callHangupTime &&
          (!rawStatus ||
            c.hangupBy === '-' ||
            !c.hangupBy ||
            statusLower.includes('progress') ||
            statusLower === 'ringing')
        ) {
          continue
        }

        const callSid = String(c.callSid || c._id || '').trim()

        const remotePhone = c.callType === 'Incoming' ? (c.from || c.to || '') : (c.to || c.from || '')
        const variants = getLast10Variants(remotePhone)
        if (variants.length === 0) continue

        let matchedLead: any = null
        for (const v of variants) {
          if (phoneVariantToLead.has(v)) {
            matchedLead = phoneVariantToLead.get(v)
            break
          }
        }
        if (matchedLead && leadMutationState.has(matchedLead.id)) {
          matchedLead = leadMutationState.get(matchedLead.id)
        }

        // Identify caller accurately via CallHippo callerEmail -> CRM user
        const callerEmail = (c.callerEmail || '').toLowerCase().trim()
        const callerName = (c.caller || '').trim() || (callerEmail ? callerEmail.split('@')[0] : 'Counselor')
        let counselorUserId: string | null = null

        if (callerEmail && emailToUserId.has(callerEmail)) {
          counselorUserId = emailToUserId.get(callerEmail)!
        } else if (callerName) {
          const lowerName = callerName.toLowerCase()
          if (nameToUserId.has(lowerName)) {
            counselorUserId = nameToUserId.get(lowerName)!
          } else {
            const firstToken = lowerName.split(' ')[0]
            if (firstToken && nameToUserId.has(firstToken)) {
              counselorUserId = nameToUserId.get(firstToken)!
            }
          }
        }

        // If CallHippo explicitly specifies a callerEmail that does not match any CRM user
        // (e.g. an external agency sharing the billing account like edfusionglobal / hntrix), skip it.
        if (!counselorUserId && !callerEmail && matchedLead?.owner_id) {
          counselorUserId = matchedLead.owner_id
        }

        // Skip external CallHippo lines/users not belonging to CRM counselors
        if (!counselorUserId) {
          continue
        }

        const callDate = parseCallTimestamp(c)
        const callTimeMs = callDate.getTime()
        const callIso = callDate.toISOString()

        const rawTalkSeconds = parseDurationHMS(c.callDuration)
        const isMachine = statusLower.includes('machine') || statusLower.includes('voicemail')
        const talkSeconds = isMachine ? 0 : rawTalkSeconds
        const outcome = mapCallHippoOutcome(rawStatus, talkSeconds)

        // Build rich CallHippo activity text upfront so legacy webhook/timer rows can also be upgraded with CallSID
        const durationDisplay = isMachine
          ? `0s (Voicemail / Machine${rawTalkSeconds > 0 ? ` ${rawTalkSeconds}s` : ''})`
          : formatCallDuration(talkSeconds)

        const activityText = [
          `🎙️ CallHippo Call Logged (${outcome})`,
          !matchedLead ? `• Destination: ${remotePhone}` : null,
          `• Call Duration: ${durationDisplay}`,
          `• Outcome: ${outcome}`,
          `• Direction: ${c.callType === 'Incoming' ? 'Inbound' : 'Outbound'}`,
          `• Line: ${c.from || ''}${c.fromName ? ` (${c.fromName})` : ''}`,
          `• Agent: ${callerName}${callerEmail ? ` (${callerEmail})` : ''}`,
          c.callNotes ? `• Notes: ${c.callNotes}` : null,
          c.recordingUrl ? `• Recording: ${c.recordingUrl}` : null,
          callSid ? `• CallSID: ${callSid}` : null,
        ]
          .filter(Boolean)
          .join('\n')

        // Check if this CallSID already exists and reconcile if CallHippo finalized a different outcome/duration
        if (callSid && existingActBySid.has(callSid)) {
          const existingAct = existingActBySid.get(callSid)!
          const needsReconcile =
            existingAct.outcome !== outcome ||
            existingAct.text !== activityText ||
            (counselorUserId && existingAct.user_id !== counselorUserId)

          if (needsReconcile) {
            const prevOutcome = existingAct.outcome
            await supabase
              .from('activities')
              .update({
                outcome,
                text: activityText,
                user_id: counselorUserId || existingAct.user_id,
                time: callIso,
              })
              .eq('id', existingAct.id)

            existingAct.outcome = outcome
            existingAct.text = activityText
            if (counselorUserId) existingAct.user_id = counselorUserId

            if (
              outcome === 'Connected' &&
              talkSeconds > 40 &&
              prevOutcome !== 'Connected' &&
              matchedLead &&
              callTimeMs >= nowMs - 6 * 24 * 60 * 60 * 1000
            ) {
              sendMetaCrmEvent({
                eventName: 'Contact',
                leadId: extractMetaLeadIdFromMetadata(matchedLead.metadata),
                crmLeadId: matchedLead.id,
                name: matchedLead.name,
                email: matchedLead.email,
                phone: matchedLead.phone || remotePhone,
                country: matchedLead.country,
                stage: matchedLead.stage || 'Connected',
                eventTime: Math.floor(callTimeMs / 1000),
                eventId: callSid ? `bw_call_${callSid}_Contact` : undefined,
              })
                .then(r =>
                  supabase.from('audit_logs').insert([
                    {
                      lead_id: matchedLead.id,
                      action: r.success ? 'META_CAPI_SENT' : 'META_CAPI_ERROR',
                      field_name: 'meta_capi',
                      new_value: 'Contact',
                      summary: r.success
                        ? `Meta CAPI sent 'Contact' (Call Connected - ${durationDisplay}) — fbtrace: ${r.fbtraceId || 'ok'}`
                        : `Meta CAPI FAILED for 'Contact' (Call Connected): ${r.error}`,
                      created_at: new Date().toISOString(),
                    },
                  ])
                )
                .catch(() => {})
            }

            if (matchedLead) {
              const prevLastCallMs = matchedLead.metadata?.last_call_at
                ? new Date(matchedLead.metadata.last_call_at).getTime()
                : 0
              if (callTimeMs >= prevLastCallMs) {
                const updatedMeta = {
                  ...(matchedLead.metadata || {}),
                  last_call_at: callIso,
                  last_call_outcome: outcome,
                  last_call_duration: durationDisplay,
                }
                await supabase
                  .from('leads')
                  .update({ last_call_outcome: outcome, metadata: updatedMeta })
                  .eq('id', matchedLead.id)
                leadMutationState.set(matchedLead.id, {
                  ...matchedLead,
                  last_call_outcome: outcome,
                  metadata: updatedMeta,
                })
              }
            }
            updatedExisting++
          } else {
            alreadySynced++
          }
          continue
        }

        // Check for existing activity already logged by webhook/timer within +-6 minutes
        // (Only match activities that do NOT already carry a different CallSID)
        const DEDUPE_WINDOW_MS = 6 * 60 * 1000
        const extractSid = (text: string) => text.match(/CallSID:\s*([A-Za-z0-9_-]+)/i)?.[1] || null

        if (matchedLead) {
          const leadActs = actsByLead.get(matchedLead.id) || []
          const candidates = leadActs.filter(a => {
            const aSid = extractSid(a.text)
            if (aSid && callSid && aSid !== callSid) return false
            if (Math.abs(a.timeMs - callTimeMs) > DEDUPE_WINDOW_MS) return false
            if (counselorUserId && a.user_id === counselorUserId) return true
            if (!a.user_id || a.text.includes('Agent: Counselor')) return true
            return false
          })

          // Prefer upgrading an existing CallHippo webhook/timer record lacking CallSID
          const duplicateAct =
            candidates.find(a => a.text.includes('CallHippo')) || candidates[0]

          if (duplicateAct) {
            const existingSid = extractSid(duplicateAct.text)
            if (!existingSid && callSid) {
              await supabase
                .from('activities')
                .update({
                  outcome,
                  text: activityText,
                  user_id: counselorUserId || duplicateAct.user_id,
                  time: callIso,
                })
                .eq('id', duplicateAct.id)
              duplicateAct.text = activityText
              duplicateAct.outcome = outcome
              duplicateAct.user_id = counselorUserId || duplicateAct.user_id
              existingActBySid.set(callSid, {
                id: duplicateAct.id,
                outcome,
                text: activityText,
                user_id: duplicateAct.user_id,
                lead: matchedLead.id,
              })
              updatedExisting++
            } else {
              alreadySynced++
            }
            continue
          }
        } else {
          const dupUnmatched = unmatchedActs.find(a => {
            const aSid = extractSid(a.text)
            if (aSid && callSid && aSid !== callSid) return false
            return (
              Math.abs(a.timeMs - callTimeMs) <= DEDUPE_WINDOW_MS &&
              a.user_id === counselorUserId &&
              a.text.includes(remotePhone)
            )
          })
          if (dupUnmatched) {
            const existingSid = extractSid(dupUnmatched.text)
            if (!existingSid && callSid) {
              await supabase
                .from('activities')
                .update({
                  outcome,
                  text: activityText,
                  time: callIso,
                })
                .eq('id', dupUnmatched.id)
              dupUnmatched.text = activityText
              dupUnmatched.outcome = outcome
              existingActBySid.set(callSid, {
                id: dupUnmatched.id,
                outcome,
                text: activityText,
                user_id: dupUnmatched.user_id,
                lead: null,
              })
              updatedExisting++
            } else {
              alreadySynced++
            }
            continue
          }
          unmatchedCount++
        }

        const { data: insertedAct, error: insErr } = await supabase
          .from('activities')
          .insert([
            {
              lead: matchedLead ? matchedLead.id : null,
              user_id: counselorUserId,
              type: 'call',
              outcome,
              text: activityText,
              time: callIso,
            },
          ])
          .select('id')
          .single()

        if (insErr) {
          errors.push(`Insert activity error (${remotePhone}): ${insErr.message}`)
          continue
        }

        newlyInserted++
        if (callerEmail.includes('harry')) harrySyncedCount++
        if (callSid) {
          existingActBySid.set(callSid, {
            id: insertedAct?.id || callSid,
            outcome,
            text: activityText,
            user_id: counselorUserId,
            lead: matchedLead ? matchedLead.id : null,
          })
        }

        if (matchedLead) {
          if (!actsByLead.has(matchedLead.id)) actsByLead.set(matchedLead.id, [])
          actsByLead.get(matchedLead.id)!.push({
            id: insertedAct?.id || callSid,
            user_id: counselorUserId,
            outcome,
            timeMs: callTimeMs,
            text: activityText,
          })

          // Safely update lead stats without overwriting newer manual calls or manual stage progress
          const newAttempts = (matchedLead.attempts || 0) + 1
          const prevLastCallMs = matchedLead.metadata?.last_call_at
            ? new Date(matchedLead.metadata.last_call_at).getTime()
            : 0

          const updatePayload: Record<string, any> = {
            attempts: newAttempts,
          }

          if (callTimeMs >= prevLastCallMs) {
            updatePayload.last_call_outcome = outcome
            updatePayload.metadata = {
              ...(matchedLead.metadata || {}),
              last_call_at: callIso,
              last_call_outcome: outcome,
              last_call_duration: durationDisplay,
            }
          }

          // Only auto-advance stage if lead is still untouched ('New' / 'Attempted contact')
          // Connect 1-3 mean unanswered call attempts, so Connected calls are never put into Connect 1.
          if (!matchedLead.stage || matchedLead.stage === 'New' || matchedLead.stage === 'Attempted contact') {
            if (outcome === 'No Answer') {
              updatePayload.stage = 'Not connected'
            } else if (outcome === 'Call back') {
              updatePayload.stage = 'Call back'
            }
          }

          await supabase.from('leads').update(updatePayload).eq('id', matchedLead.id)

          if (outcome === 'Connected' && talkSeconds > 40 && callTimeMs >= nowMs - 6 * 24 * 60 * 60 * 1000) {
            sendMetaCrmEvent({
              eventName: 'Contact',
              leadId: extractMetaLeadIdFromMetadata(matchedLead.metadata),
              crmLeadId: matchedLead.id,
              name: matchedLead.name,
              email: matchedLead.email,
              phone: matchedLead.phone || remotePhone,
              country: matchedLead.country,
              stage: updatePayload.stage || matchedLead.stage || 'Connected',
              eventTime: Math.floor(callTimeMs / 1000),
              eventId: callSid ? `bw_call_${callSid}_Contact` : undefined,
            })
              .then(r =>
                supabase.from('audit_logs').insert([
                  {
                    lead_id: matchedLead.id,
                    action: r.success ? 'META_CAPI_SENT' : 'META_CAPI_ERROR',
                    field_name: 'meta_capi',
                    new_value: 'Contact',
                    summary: r.success
                      ? `Meta CAPI sent 'Contact' (Call Connected - ${durationDisplay}) — fbtrace: ${r.fbtraceId || 'ok'}`
                      : `Meta CAPI FAILED for 'Contact' (Call Connected): ${r.error}`,
                    created_at: new Date().toISOString(),
                  },
                ])
              )
              .catch(() => {})
          } else if (updatePayload.stage === 'Call back') {
            sendMetaCrmEvent({
              eventName: 'Schedule',
              leadId: extractMetaLeadIdFromMetadata(matchedLead.metadata),
              crmLeadId: matchedLead.id,
              name: matchedLead.name,
              email: matchedLead.email,
              phone: matchedLead.phone,
              country: matchedLead.country,
              stage: updatePayload.stage,
            }).catch(() => {})
          }

          leadMutationState.set(matchedLead.id, {
            ...matchedLead,
            ...updatePayload,
            metadata: updatePayload.metadata || matchedLead.metadata,
          })
        } else {
          unmatchedActs.push({
            id: insertedAct?.id || callSid,
            user_id: counselorUserId,
            outcome,
            timeMs: callTimeMs,
            text: activityText,
          })
        }
      }

      lastSyncTimestampMs = Date.now()
      return {
        success: true,
        totalFetched,
        alreadySynced,
        newlyInserted,
        updatedExisting,
        unmatchedCount,
        harrySyncedCount,
        errors,
      }
    } catch (err: any) {
      errors.push(err?.message || 'Unknown sync failure')
      return {
        success: false,
        totalFetched,
        alreadySynced,
        newlyInserted,
        updatedExisting,
        unmatchedCount,
        harrySyncedCount,
        errors,
      }
    } finally {
      inFlightSyncPromise = null
    }
  })()

  return inFlightSyncPromise
}
