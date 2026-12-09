import crypto from 'crypto'

export interface MetaCrmEventPayload {
  eventName: string // e.g. 'Lead', 'Qualified', 'Enrolled', 'Contact'
  leadId?: string | number | null // Meta leadgen_id if available
  crmLeadId?: string | null
  email?: string | null
  phone?: string | null
  country?: string | null
  stage?: string | null
  eventTime?: number // UNIX timestamp in seconds
  testEventCode?: string | null // Test event code from Events Manager Test Events tab
}

export interface MetaCapiResponse {
  success: boolean
  eventsReceived?: number
  fbtraceId?: string
  error?: string
  raw?: any
}

/**
 * SHA-256 Hashing according to Meta Conversions API specifications:
 * - lowercase, trimmed
 */
export function hashForMeta(value: string | null | undefined): string | null {
  if (!value) return null
  const cleaned = value.trim().toLowerCase()
  if (!cleaned) return null
  return crypto.createHash('sha256').update(cleaned).digest('hex')
}

/**
 * Normalizes and hashes phone number for Meta CAPI:
 * - Removes non-digits
 * - Must include country code without '+'
 */
export function hashPhoneForMeta(phone: string | null | undefined): string | null {
  if (!phone) return null
  const digitsOnly = phone.replace(/[^0-9]/g, '')
  if (digitsOnly.length < 7) return null
  return crypto.createHash('sha256').update(digitsOnly).digest('hex')
}

/**
 * Meta expects user_data.country as a hashed lowercase ISO 3166-1 alpha-2 code.
 * The CRM stores country names ("UK", "UAE", "Trinidad & Tobago"), so map them first.
 */
const COUNTRY_TO_ISO2: Record<string, string> = {
  usa: 'us', 'united states': 'us', us: 'us',
  uk: 'gb', 'united kingdom': 'gb', england: 'gb', gb: 'gb',
  canada: 'ca', australia: 'au', germany: 'de', ireland: 'ie',
  'saudi arabia': 'sa', 'south africa': 'za', uae: 'ae', 'united arab emirates': 'ae',
  india: 'in', philippines: 'ph', indonesia: 'id', denmark: 'dk', netherlands: 'nl',
  'trinidad & tobago': 'tt', 'trinidad and tobago': 'tt', qatar: 'qa', oman: 'om',
  kenya: 'ke', ghana: 'gh', nigeria: 'ng', pakistan: 'pk', mexico: 'mx', vietnam: 'vn',
}

export function countryToIso2(country: string | null | undefined): string | null {
  if (!country) return null
  const key = country.trim().toLowerCase()
  if (COUNTRY_TO_ISO2[key]) return COUNTRY_TO_ISO2[key]
  return /^[a-z]{2}$/.test(key) ? key : null
}

/**
 * Pull the Meta leadgen_id (the ID Meta needs to match CRM events back to the
 * lead ad) out of whatever shape the lead's metadata was stored in.
 */
export function extractLeadgenId(metadata: any): string | null {
  if (!metadata || typeof metadata !== 'object') return null
  const raw = metadata.raw || {}
  const candidates = [
    metadata.leadgen_id,
    raw.leadgenId,
    raw.leadgen_id,
    raw.graphData?.id,
    raw.lead_id,
    raw.id,
  ]
  for (const c of candidates) {
    if (c !== null && c !== undefined && /^\d{10,20}$/.test(String(c))) return String(c)
  }
  return null
}

/**
 * Send CRM Lead Event to Meta Conversions API (CAPI)
 */
export async function sendMetaCrmEvent(
  payload: MetaCrmEventPayload,
  config?: { datasetId?: string; accessToken?: string }
): Promise<MetaCapiResponse> {
  const datasetId =
    config?.datasetId ||
    process.env.META_DATASET_ID ||
    process.env.NEXT_PUBLIC_META_DATASET_ID ||
    '1035625342113755'

  const accessToken =
    config?.accessToken ||
    process.env.META_ACCESS_TOKEN ||
    process.env.META_PAGE_ACCESS_TOKEN ||
    process.env.NEXT_PUBLIC_META_ACCESS_TOKEN ||
    ''

  if (!accessToken) {
    console.warn('[Meta CAPI] Skipped: No META_ACCESS_TOKEN configured.')
    return {
      success: false,
      error: 'Missing META_ACCESS_TOKEN. Please generate and provide an Access Token in CRM Settings.'
    }
  }

  const hashedEmail = hashForMeta(payload.email)
  const hashedPhone = hashPhoneForMeta(payload.phone)

  const userData: Record<string, any> = {}
  if (hashedEmail) userData.em = [hashedEmail]
  if (hashedPhone) userData.ph = [hashedPhone]

  const iso2 = countryToIso2(payload.country)
  if (iso2) {
    userData.country = [crypto.createHash('sha256').update(iso2).digest('hex')]
  }

  // If this lead came from a Meta Lead Ad, include the lead_id.
  // Sent as a number when it fits safely in JS, otherwise as a string so no digits are lost.
  if (payload.leadId && /^\d{10,20}$/.test(String(payload.leadId))) {
    const asNum = Number(payload.leadId)
    userData.lead_id = Number.isSafeInteger(asNum) ? asNum : String(payload.leadId)
  }

  const eventTime = payload.eventTime || Math.floor(Date.now() / 1000)
  const eventName = payload.eventName || 'Lead'

  const eventItem: Record<string, any> = {
    event_name: eventName,
    event_time: eventTime,
    // Same lead + same milestone = same event_id, so Meta de-duplicates repeat stage changes
    ...(payload.crmLeadId ? { event_id: `${payload.crmLeadId}-${eventName}` } : {}),
    action_source: 'system_generated',
    user_data: userData,
    custom_data: {
      event_source: 'crm',
      lead_event_source: 'Bridgewell CRM',
      crm_lead_id: payload.crmLeadId || undefined,
      stage: payload.stage || undefined
    }
  }

  const requestBody: Record<string, any> = {
    data: [eventItem]
  }

  // Include test_event_code if sending to Events Manager Test Events tab
  if (payload.testEventCode) {
    requestBody.test_event_code = payload.testEventCode
  }

  const apiUrl = `https://graph.facebook.com/v21.0/${datasetId}/events?access_token=${accessToken}`

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody)
    })

    const data = await res.json()

    if (!res.ok) {
      console.error('[Meta CAPI Error]', data)
      return {
        success: false,
        error: data.error?.message || `HTTP ${res.status}: Failed to send event to Meta`,
        raw: data
      }
    }

    return {
      success: true,
      eventsReceived: data.events_received || 1,
      fbtraceId: data.fbtrace_id,
      raw: data
    }
  } catch (err: any) {
    console.error('[Meta CAPI Network Error]', err)
    return {
      success: false,
      error: err.message || 'Network error connecting to Meta Conversions API'
    }
  }
}
