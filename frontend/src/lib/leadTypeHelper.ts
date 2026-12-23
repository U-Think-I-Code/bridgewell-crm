/**
 * Lead Service Track Helper (Study Abroad vs Visa Process vs SAP Programs)
 * Segregates leads into three distinct counseling operations:
 * 1. 'study_abroad': University admissions, programme shortlisting, degrees, intakes
 * 2. 'visa_process': F-1 visa preparation, SEVIS I-901 fee, I-20 documentation, mock interviews
 * 3. 'sap_program': SAP ERP career & certification programs (SAP FICO, SAP HANA, S/4HANA, MM, SD, ABAP, etc.)
 */

export type LeadServiceType = 'study_abroad' | 'visa_process' | 'sap_program'
export type ServiceTrack = 'all' | LeadServiceType

export const SAP_SUB_PROGRAMS = [
  'SAP FICO',
  'SAP HANA',
  'SAP S/4HANA',
  'SAP PM',
  'SAP MM',
  'SAP SD',
  'SAP ABAP',
  'SAP Basis',
  'SAP HR / HCM',
  'SAP SuccessFactors',
  'SAP Ariba',
  'SAP BW/BI',
  'SAP PP',
  'SAP Program',
] as const

const SAP_MODULE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'SAP FICO', regex: /\b(sap[\s_-]*fico|fico|fi[\s/-]*co)\b/i },
  { label: 'SAP S/4HANA', regex: /\b(s\/4\s*hana|s4\s*hana|s\/4hana|s4hana|sap\s*s4)\b/i },
  { label: 'SAP HANA', regex: /\b(sap[\s_-]*hana|hana)\b/i },
  { label: 'SAP PM', regex: /\b(sap[\s_-]*pm|sap[\s_-]*project[\s_-]*management)\b/i },
  { label: 'SAP MM', regex: /\b(sap[\s_-]*mm|materials?\s*management)\b/i },
  { label: 'SAP SD', regex: /\b(sap[\s_-]*sd|sales\s*(and|&)\s*distribution)\b/i },
  { label: 'SAP ABAP', regex: /\b(sap[\s_-]*abap|abap)\b/i },
  { label: 'SAP Basis', regex: /\b(sap[\s_-]*basis)\b/i },
  { label: 'SAP SuccessFactors', regex: /\b(successfactors|success\s*factors|sap[\s_-]*sf)\b/i },
  { label: 'SAP HR / HCM', regex: /\b(sap[\s_-]*(hr|hcm))\b/i },
  { label: 'SAP Ariba', regex: /\b(sap[\s_-]*ariba|ariba)\b/i },
  { label: 'SAP BW/BI', regex: /\b(sap[\s_-]*(bw|bi|bw\/4hana|bw4hana))\b/i },
  { label: 'SAP PP', regex: /\b(sap[\s_-]*pp|production\s*planning)\b/i },
]

const GENERIC_SAP_REGEX = /\b(sap|sap[\s_-]*erp|sap[\s_-]*program|sap[\s_-]*course|sap[\s_-]*training|sap[\s_-]*module)\b/i

function buildLeadSearchHaystack(lead: {
  source?: string | null
  course?: string | null
  programme_level?: string | null
  country?: string | null
  phone?: string | null
  metadata?: any
}): string {
  const meta = (lead.metadata && typeof lead.metadata === 'object') ? lead.metadata : {}
  const campaignAnswers = (meta.campaign_answers && typeof meta.campaign_answers === 'object') ? meta.campaign_answers : {}

  const answerParts = Object.entries(campaignAnswers).map(([k, v]) => `${k} ${String(v ?? '')}`)
  const metaParts = [
    meta.imported_file,
    meta.campaign_name,
    meta.ad_name,
    meta.adset_name,
    meta.form_name,
    meta.sap_program,
    meta.program,
    meta.course,
    meta.programme,
  ].filter(Boolean)

  return [
    lead.source || '',
    lead.course || '',
    lead.programme_level || '',
    ...metaParts,
    ...answerParts,
  ]
    .join(' ')
    .trim()
}

export function detectSapSubProgram(lead: {
  source?: string | null
  course?: string | null
  programme_level?: string | null
  country?: string | null
  phone?: string | null
  metadata?: any
}): string | null {
  if (!lead) return null
  const meta = (lead.metadata && typeof lead.metadata === 'object') ? lead.metadata : {}

  if (typeof meta.sap_program === 'string' && meta.sap_program.trim() && meta.sap_program.trim() !== 'SAP Program') {
    return meta.sap_program.trim()
  }

  const haystack = buildLeadSearchHaystack(lead)
  for (const mod of SAP_MODULE_PATTERNS) {
    if (mod.regex.test(haystack)) {
      return mod.label
    }
  }

  if (
    meta.service_type === 'sap_program' ||
    meta.service_type === 'sap' ||
    GENERIC_SAP_REGEX.test(haystack)
  ) {
    return 'SAP Program'
  }

  return null
}

export function getLeadServiceType(lead: {
  source?: string | null
  course?: string | null
  programme_level?: string | null
  country?: string | null
  phone?: string | null
  metadata?: any
}): LeadServiceType {
  if (!lead) return 'study_abroad'

  const meta = (lead.metadata && typeof lead.metadata === 'object') ? lead.metadata : {}
  const campaignAnswers = (meta.campaign_answers && typeof meta.campaign_answers === 'object') ? meta.campaign_answers : {}
  const sourceStr = String(lead.source || '').toLowerCase()
  const fileName = String(meta.imported_file || '').toLowerCase()
  const countryStr = String(lead.country || '').toLowerCase()
  const phoneClean = String(lead.phone || '').replace(/[^\d+]/g, '')

  // 1. Explicitly tagged in metadata
  if (meta.service_type === 'sap_program' || meta.service_type === 'sap') return 'sap_program'
  if (meta.service_type === 'visa_process' || meta.service_type === 'visa') return 'visa_process'
  if (meta.service_type === 'study_abroad') return 'study_abroad'

  // 2. SAP Programs detection (SAP FICO, SAP HANA, S/4HANA, MM, SD, ABAP, etc.)
  const haystack = buildLeadSearchHaystack(lead)
  if (GENERIC_SAP_REGEX.test(haystack) || SAP_MODULE_PATTERNS.some(m => m.regex.test(haystack))) {
    return 'sap_program'
  }

  // 3. Trinidad & Tobago leads (+1868) are dedicated Visa Process campaigns
  if (
    countryStr.includes('trinidad') ||
    countryStr.includes('tobago') ||
    countryStr === 'tt' ||
    sourceStr.includes('trinidad') ||
    fileName.includes('trinidad') ||
    phoneClean.startsWith('+1868') ||
    phoneClean.startsWith('1868')
  ) {
    return 'visa_process'
  }

  // 4. Check for Visa service campaign questions (e.g. "1. Which visa service are you interested in?")
  const allMetaKeys = [
    ...Object.keys(meta),
    ...Object.keys(campaignAnswers),
  ].map(k => k.toLowerCase())

  const hasVisaServiceQuestion = allMetaKeys.some(
    k => k.includes('visa_service') || k.includes('visa service') || k.includes('which visa')
  )
  if (hasVisaServiceQuestion) {
    return 'visa_process'
  }

  // 5. Check for Visa keywords in source or uploaded file name
  if (sourceStr.includes('visa') || fileName.includes('visa')) {
    return 'visa_process'
  }

  // 6. Check for US Student Visa campaign questions (SEVIS, I-20, DS-160, Embassy)
  const isVisaCampaign =
    campaignAnswers['SEVIS I-901 Fee Paid?'] !== undefined ||
    campaignAnswers['I-20 Received From US University?'] !== undefined ||
    campaignAnswers['Admitted US University'] !== undefined ||
    meta['have_you_paid_your_sevis_i-901_fee?'] !== undefined ||
    meta['have_you_received_your_i-20_from_a_us_university?'] !== undefined ||
    meta['which_us_university_have_you_been_admitted_to?'] !== undefined

  if (isVisaCampaign) {
    return 'visa_process'
  }

  // 7. Default to study abroad for course/degree applicants
  return 'study_abroad'
}

/**
 * Returns UI badge metadata for a lead's service track
 */
export function getServiceBadgeInfo(type: LeadServiceType) {
  if (type === 'sap_program') {
    return {
      label: 'SAP Program',
      icon: '💼',
      bgColor: 'bg-teal-50',
      textColor: 'text-teal-700',
      borderColor: 'border-teal-200',
      badgeClass: 'bg-teal-50 text-teal-700 border-teal-200',
      description: 'SAP FICO, SAP HANA, S/4HANA & ERP Modules'
    }
  }

  if (type === 'visa_process') {
    return {
      label: 'Visa Process',
      icon: '🛂',
      bgColor: 'bg-indigo-50',
      textColor: 'text-indigo-700',
      borderColor: 'border-indigo-200',
      badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      description: 'F-1 Visa, SEVIS & Mock Interview Prep'
    }
  }

  return {
    label: 'Study Abroad',
    icon: '🎓',
    bgColor: 'bg-blue-50',
    textColor: 'text-blue-700',
    borderColor: 'border-blue-200',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    description: 'University Admissions & Course Shortlisting'
  }
}
