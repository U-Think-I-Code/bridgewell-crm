import crypto from 'crypto'
import { supabase } from './supabase'

export interface MetaCrmEventPayload {
  eventName: string // e.g. 'Lead', 'Qualified', 'Contact', 'Schedule', 'SubmitApplication', 'CompleteRegistration'
  leadId?: string | number | null // Meta 15-16 digit leadgen_id if available
  crmLeadId?: string | null
  name?: string | null
  email?: string | null
  phone?: string | null
  country?: string | null
  stage?: string | null
  eventTime?: number // UNIX timestamp in seconds (must be within 7 days of now for Meta CAPI)
  eventId?: string | null
  testEventCode?: string | null // Test event code from Events Manager Test Events tab
}

export interface MetaCapiResponse {
  success: boolean
  eventsReceived?: number
  fbtraceId?: string
  error?: string
  errorCode?: number
  errorSubcode?: number
  raw?: any
}

export interface MetaConfigResult {
  datasetId: string
  accessToken: string
  source: 'override' | 'env' | 'database' | 'missing'
  adminUserId: string | null
  adminMeta: Record<string, any>
}

const DEFAULT_DATASET_ID = '1035625342113755'

/**
 * Resolve Meta Dataset ID & Access Token dynamically:
 * 1. Explicit runtime override (e.g. from Settings UI test/save)
 * 2. Supabase manager metadata (`admin@bridgewell.com` -> `languages` JSON)
 * 3. Environment variables (`META_ACCESS_TOKEN`, `META_PAGE_ACCESS_TOKEN`)
 *
 * Notice: Supabase config takes precedence over stale `.env` defaults if saved in Settings,
 * unless an explicit override is passed.
 */
export async function resolveMetaConfig(override?: {
  datasetId?: string
  accessToken?: string
}): Promise<MetaConfigResult> {
  let adminUserId: string | null = null
  let adminMeta: Record<string, any> = {}
  let dbToken = ''
  let dbDatasetId = ''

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
            if (typeof parsed.meta_access_token === 'string') {
              dbToken = parsed.meta_access_token.trim()
            }
            if (typeof parsed.meta_dataset_id === 'string') {
              dbDatasetId = parsed.meta_dataset_id.trim()
            }
          }
        } catch {}
      }
    }
  } catch {}

  const envToken = (
    process.env.META_ACCESS_TOKEN ||
    process.env.META_PAGE_ACCESS_TOKEN ||
    process.env.NEXT_PUBLIC_META_ACCESS_TOKEN ||
    ''
  ).trim()

  const envDatasetId = (
    process.env.META_DATASET_ID ||
    process.env.NEXT_PUBLIC_META_DATASET_ID ||
    ''
  ).trim()

  const overrideToken = (override?.accessToken || '').trim()
  const overrideDatasetId = (override?.datasetId || '').trim()

  const accessToken = overrideToken || dbToken || envToken
  const datasetId = overrideDatasetId || dbDatasetId || envDatasetId || DEFAULT_DATASET_ID

  const source: MetaConfigResult['source'] = overrideToken
    ? 'override'
    : dbToken
      ? 'database'
      : envToken
        ? 'env'
        : 'missing'

  return {
    datasetId,
    accessToken,
    source,
    adminUserId,
    adminMeta,
  }
}

/**
 * SHA-256 Hashing according to Meta Conversions API specifications:
 * lowercase, trimmed
 */
export function hashForMeta(value: string | null | undefined): string | null {
  if (!value) return null
  const cleaned = value.trim().toLowerCase()
  if (!cleaned) return null
  return crypto.createHash('sha256').update(cleaned).digest('hex')
}

/**
 * Normalizes and hashes phone number for Meta CAPI:
 * Removes non-digits (keeps country code without '+')
 */
export function hashPhoneForMeta(phone: string | null | undefined): string | null {
  if (!phone) return null
  const digitsOnly = phone.replace(/[^0-9]/g, '')
  if (digitsOnly.length < 7) return null
  return crypto.createHash('sha256').update(digitsOnly).digest('hex')
}

/**
 * Convert country names / strings into ISO 3166-1 alpha-2 lowercase code
 * required by Meta Conversions API before SHA-256 hashing.
 */
export function toIsoCountryCode(country: string | null | undefined): string | null {
  if (!country) return null
  const raw = country.trim().toLowerCase()
  if (!raw || raw === 'global' || raw === 'other' || raw === 'unknown') return null
  if (/^[a-z]{2}$/.test(raw)) return raw

  if (raw === 'usa' || raw.includes('united states') || raw === 'america') return 'us'
  if (raw === 'uk' || raw.includes('united kingdom') || raw.includes('britain') || raw === 'england') return 'gb'
  if (raw.includes('india')) return 'in'
  if (raw.includes('canada')) return 'ca'
  if (raw.includes('australia')) return 'au'
  if (raw.includes('germany') || raw.includes('deutschland')) return 'de'
  if (raw.includes('ireland')) return 'ie'
  if (raw.includes('saudi') || raw === 'ksa') return 'sa'
  if (raw.includes('south africa') || raw === 'rsa') return 'za'
  if (raw.includes('uae') || raw.includes('dubai') || raw.includes('emirates')) return 'ae'
  if (raw.includes('philippines')) return 'ph'
  if (raw.includes('indonesia')) return 'id'
  if (raw.includes('denmark')) return 'dk'
  if (raw.includes('netherlands') || raw.includes('holland')) return 'nl'
  if (raw.includes('trinidad')) return 'tt'
  if (raw.includes('pakistan')) return 'pk'
  if (raw.includes('bangladesh')) return 'bd'
  if (raw.includes('nepal')) return 'np'
  if (raw.includes('nigeria')) return 'ng'
  if (raw.includes('ghana')) return 'gh'
  if (raw.includes('kenya')) return 'ke'
  if (raw.includes('sri lanka')) return 'lk'
  return null
}

/**
 * Clean Meta numeric leadgen_id (strips Meta CSV `l:` prefix, preserves full digit precision)
 */
export function cleanMetaLeadId(rawId: string | number | null | undefined): string | null {
  if (rawId === null || rawId === undefined) return null
  const s = String(rawId).trim().replace(/^l:/i, '')
  if (/^\d{8,22}$/.test(s)) return s
  return null
}

/**
 * Extract Meta Leadgen ID from CRM lead metadata (webhook or Meta CSV import)
 */
export function extractMetaLeadIdFromMetadata(metadata: any): string | null {
  if (!metadata || typeof metadata !== 'object') return null
  const candidates = [
    metadata.leadgen_id,
    metadata.lead_id,
    metadata.meta_lead_id,
    metadata.raw?.leadgen_id,
    metadata.raw?.leadgenId,
    metadata.raw?.lead_id,
    metadata.raw?.id,
    metadata.id,
    metadata.campaign_answers?.['Lead Id'],
    metadata.campaign_answers?.['Leadgen Id'],
    metadata.campaign_answers?.['Id'],
  ]
  for (const c of candidates) {
    const cleaned = cleanMetaLeadId(c)
    if (cleaned) return cleaned
  }
  return null
}

/**
 * Verify Dataset ID + Access Token directly against Meta Graph API
 */
export async function verifyMetaCapiConnection(override?: {
  datasetId?: string
  accessToken?: string
}): Promise<{
  configured: boolean
  valid: boolean
  datasetId: string
  datasetName?: string
  source: MetaConfigResult['source']
  error?: string
  errorCode?: number
  errorSubcode?: number
}> {
  const cfg = await resolveMetaConfig(override)
  if (!cfg.accessToken) {
    return {
      configured: false,
      valid: false,
      datasetId: cfg.datasetId,
      source: cfg.source,
      error: 'Missing Meta Access Token. Paste a never-expiring System User Token in Settings > Meta Ads.',
    }
  }

  try {
    const url = `https://graph.facebook.com/v21.0/${cfg.datasetId}?fields=id,name&access_token=${encodeURIComponent(cfg.accessToken)}`
    const res = await fetch(url, { method: 'GET', cache: 'no-store' })
    const data = await res.json()

    if (!res.ok || data.error) {
      return {
        configured: true,
        valid: false,
        datasetId: cfg.datasetId,
        source: cfg.source,
        error: data?.error?.message || `HTTP ${res.status}: Invalid Meta Access Token or Dataset ID`,
        errorCode: data?.error?.code,
        errorSubcode: data?.error?.error_subcode,
      }
    }

    return {
      configured: true,
      valid: true,
      datasetId: cfg.datasetId,
      datasetName: data?.name || `Dataset ${cfg.datasetId}`,
      source: cfg.source,
    }
  } catch (err: any) {
    return {
      configured: true,
      valid: false,
      datasetId: cfg.datasetId,
      source: cfg.source,
      error: err?.message || 'Network error reaching Meta Graph API',
    }
  }
}

/**
 * Send CRM Lead Event to Meta Conversions API (CAPI)
 */
export async function sendMetaCrmEvent(
  payload: MetaCrmEventPayload,
  config?: { datasetId?: string; accessToken?: string }
): Promise<MetaCapiResponse> {
  const resolved = await resolveMetaConfig(config)
  const datasetId = resolved.datasetId
  const accessToken = resolved.accessToken

  if (!accessToken) {
    console.warn('[Meta CAPI] Skipped: No META_ACCESS_TOKEN configured.')
    return {
      success: false,
      error: 'Missing META_ACCESS_TOKEN. Please generate and save a System User Access Token in Settings > Meta Ads.'
    }
  }

  const hashedEmail = hashForMeta(payload.email)
  const hashedPhone = hashPhoneForMeta(payload.phone)
  const isoCountry = toIsoCountryCode(payload.country)
  const hashedCountry = isoCountry ? hashForMeta(isoCountry) : null

  const nameParts = (payload.name || '').trim().split(/\s+/).filter(Boolean)
  const hashedFirstName = nameParts.length > 0 ? hashForMeta(nameParts[0]) : null
  const hashedLastName = nameParts.length > 1 ? hashForMeta(nameParts.slice(1).join(' ')) : null

  const userData: Record<string, any> = {}
  if (hashedEmail) userData.em = [hashedEmail]
  if (hashedPhone) userData.ph = [hashedPhone]
  if (hashedFirstName) userData.fn = [hashedFirstName]
  if (hashedLastName) userData.ln = [hashedLastName]
  if (hashedCountry) userData.country = [hashedCountry]

  // Attach numeric Meta leadgen_id if available (critical for Conversion Leads matching)
  const cleanLeadId = cleanMetaLeadId(payload.leadId)
  if (cleanLeadId) {
    userData.lead_id = cleanLeadId
  }

  const nowSecs = Math.floor(Date.now() / 1000)
  // Meta CAPI rejects event_time older than 7 days or in the future
  const rawTime = payload.eventTime || nowSecs
  const eventTime = Math.min(nowSecs, Math.max(nowSecs - 6 * 24 * 60 * 60, rawTime))

  const eventId =
    payload.eventId ||
    `bw_${payload.crmLeadId || cleanLeadId || 'evt'}_${payload.eventName}_${Math.floor(eventTime / 60)}`

  const customData: Record<string, any> = {
    event_source: 'crm',
    lead_event_source: 'Bridgewell CRM',
  }
  if (payload.crmLeadId) customData.crm_lead_id = payload.crmLeadId
  if (payload.stage) customData.stage = payload.stage

  const eventItem: Record<string, any> = {
    event_name: payload.eventName || 'Lead',
    event_time: eventTime,
    event_id: eventId,
    action_source: 'system_generated',
    user_data: userData,
    custom_data: customData,
  }

  const requestBody: Record<string, any> = {
    data: [eventItem],
  }

  if (payload.testEventCode) {
    requestBody.test_event_code = payload.testEventCode.trim()
  }

  const apiUrl = `https://graph.facebook.com/v21.0/${datasetId}/events?access_token=${encodeURIComponent(accessToken)}`

  try {
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      cache: 'no-store',
    })

    const data = await res.json()

    if (!res.ok || data.error) {
      console.error('[Meta CAPI Error]', data)
      return {
        success: false,
        error: data.error?.message || `HTTP ${res.status}: Failed to send event to Meta`,
        errorCode: data.error?.code,
        errorSubcode: data.error?.error_subcode,
        raw: data,
      }
    }

    return {
      success: true,
      eventsReceived: data.events_received || 1,
      fbtraceId: data.fbtrace_id,
      raw: data,
    }
  } catch (err: any) {
    console.error('[Meta CAPI Network Error]', err)
    return {
      success: false,
      error: err.message || 'Network error connecting to Meta Conversions API',
    }
  }
}
