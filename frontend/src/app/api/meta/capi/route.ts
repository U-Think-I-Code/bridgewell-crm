import { NextRequest, NextResponse } from 'next/server'
import {
  sendMetaCrmEvent,
  verifyMetaCapiConnection,
  resolveMetaConfig,
  extractMetaLeadIdFromMetadata,
} from '@/lib/metaConversions'
import { supabase } from '@/lib/supabase'

export const dynamic = 'force-dynamic'

export function mapStageToMetaEvent(stage?: string | null): string | null {
  switch (stage) {
    case 'Connected':
      return 'Contact'
    case 'Call back':
      return 'Schedule'
    case 'Qualified':
    case 'Counselling done':
    case 'Future prospect':
      return 'Qualified'
    case 'Documents in progress':
    case 'Application submitted':
      return 'SubmitApplication'
    case 'Offer received':
    case 'Enrolled':
      return 'CompleteRegistration'
    case 'New':
      return 'Lead'
    default:
      // Unanswered / non-conversion stages ('Not Connected 1', 'Not Connected 2', 'Not Connected 3',
      // legacy 'Connect 1'/'Connect 2'/'Connect 3', 'Ringing', 'Not connected', 'Not reachable',
      // 'Not interested', 'Lost', 'Junk/duplicate')
      // Strictly skipped so Meta never optimizes ads for unanswered or bad leads!
      return null
  }
}

async function logCapiAudit(params: {
  leadId?: string | null
  eventName: string
  stage?: string | null
  result: { success: boolean; fbtraceId?: string; eventsReceived?: number; error?: string }
}) {
  try {
    await supabase.from('audit_logs').insert([
      {
        lead_id: params.leadId || null,
        action: params.result.success ? 'META_CAPI_SENT' : 'META_CAPI_ERROR',
        field_name: 'meta_capi',
        new_value: params.eventName,
        summary: params.result.success
          ? `Meta CAPI sent '${params.eventName}' (Stage: ${params.stage || 'N/A'}) — events_received: ${params.result.eventsReceived ?? 1}, fbtrace: ${params.result.fbtraceId || 'ok'}`
          : `Meta CAPI FAILED for '${params.eventName}' (Stage: ${params.stage || 'N/A'}): ${params.result.error || 'Unknown error'}`,
        created_at: new Date().toISOString(),
      },
    ])
  } catch {}
}

export async function GET() {
  try {
    const [status, cfg, logsRes] = await Promise.all([
      verifyMetaCapiConnection(),
      resolveMetaConfig(),
      supabase
        .from('audit_logs')
        .select('id, action, summary, created_at')
        .in('action', ['META_CAPI_SENT', 'META_CAPI_ERROR'])
        .order('created_at', { ascending: false })
        .limit(12),
    ])

    const maskedToken = cfg.accessToken
      ? `${cfg.accessToken.slice(0, 6)}••••••${cfg.accessToken.slice(-6)}`
      : ''

    return NextResponse.json({
      configured: status.configured,
      valid: status.valid,
      datasetId: status.datasetId,
      datasetName: status.datasetName || null,
      source: status.source,
      hasAccessToken: status.configured,
      maskedToken,
      error: status.error || null,
      errorCode: status.errorCode || null,
      errorSubcode: status.errorSubcode || null,
      recentLogs: logsRes.data || [],
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { action, datasetId, accessToken, testEventCode, lead } = body

    // 1. Action: Save Meta Dataset ID & Access Token in DB (persists across Vercel deploys)
    if (action === 'save_config') {
      const cleanToken = (accessToken || '').trim()
      const cleanDataset = (datasetId || '').trim() || '1035625342113755'
      const cleanAppSecret = typeof body.appSecret === 'string' ? body.appSecret.trim() : ''

      if (!cleanToken && !cleanAppSecret) {
        return NextResponse.json({ success: false, error: 'Access Token or App Secret is required' }, { status: 400 })
      }

      const cfg = await resolveMetaConfig()
      if (!cfg.adminUserId) {
        return NextResponse.json({ success: false, error: 'Admin user row not found in database' }, { status: 500 })
      }

      if (cleanToken) {
        // First verify against Meta Graph API before saving!
        const check = await verifyMetaCapiConnection({
          datasetId: cleanDataset,
          accessToken: cleanToken,
        })

        if (!check.valid) {
          return NextResponse.json(
            {
              success: false,
              valid: false,
              error: check.error || 'Token verification failed against Meta Graph API',
              errorCode: check.errorCode,
              errorSubcode: check.errorSubcode,
            },
            { status: 400 }
          )
        }
      }

      const updatedLanguages = JSON.stringify({
        ...cfg.adminMeta,
        designation: cfg.adminMeta.designation || 'manager',
        meta_dataset_id: cleanDataset,
        ...(cleanToken ? { meta_access_token: cleanToken, meta_token_updated_at: new Date().toISOString() } : {}),
        ...(cleanAppSecret ? { meta_app_secret: cleanAppSecret } : {}),
      })

      const { error: upErr } = await supabase
        .from('users')
        .update({ languages: updatedLanguages })
        .eq('id', cfg.adminUserId)

      if (upErr) {
        return NextResponse.json({ success: false, error: upErr.message }, { status: 500 })
      }

      const verified = await verifyMetaCapiConnection()
      return NextResponse.json({
        success: true,
        valid: verified.valid,
        datasetId: cleanDataset,
        datasetName: verified.datasetName,
        source: 'database',
        message: 'Meta CAPI / Webhook configuration verified and saved permanently.',
      })
    }

    // 2. Action: Test Event dispatch
    if (action === 'test_event') {
      const eventName = lead?.eventName || 'Qualified'
      const result = await sendMetaCrmEvent(
        {
          eventName,
          name: lead?.name || 'Test Student',
          email: lead?.email || 'test.student@bridgewellacademic.com',
          phone: lead?.phone || '+919876543210',
          country: lead?.country || 'USA',
          stage: lead?.stage || 'Qualified',
          testEventCode: testEventCode || undefined,
        },
        datasetId || accessToken
          ? {
              datasetId: datasetId || undefined,
              accessToken: accessToken || undefined,
            }
          : undefined
      )

      await logCapiAudit({
        eventName,
        stage: `Test (${lead?.stage || 'Qualified'})`,
        result,
      })

      return NextResponse.json(result)
    }

    // 3. Action: Track Stage Change
    if (action === 'stage_change') {
      let { leadId, stage, name, email, phone, country, metaLeadId } = body

      const eventName = mapStageToMetaEvent(stage)
      if (!eventName) {
        return NextResponse.json({
          success: true,
          skipped: true,
          stage,
          reason: `Stage '${stage}' is not a positive conversion milestone; skipped from Meta CAPI to prevent optimizing for unqualified leads.`,
        })
      }

      let resolvedMetaLeadId = metaLeadId || null
      if (leadId) {
        try {
          const { data: leadData } = await supabase
            .from('leads')
            .select('name, email, phone, country, metadata')
            .eq('id', leadId)
            .maybeSingle()

          if (leadData) {
            name = name || leadData.name
            email = email || leadData.email
            phone = phone || leadData.phone
            country = country || leadData.country
            resolvedMetaLeadId = resolvedMetaLeadId || extractMetaLeadIdFromMetadata(leadData.metadata)
          }
        } catch (dbErr) {
          console.warn('[Meta CAPI] Could not fetch lead details from DB:', dbErr)
        }
      }

      const result = await sendMetaCrmEvent({
        eventName,
        leadId: resolvedMetaLeadId,
        crmLeadId: leadId,
        name,
        email,
        phone,
        country,
        stage,
      })

      await logCapiAudit({
        leadId,
        eventName,
        stage,
        result,
      })

      return NextResponse.json(result)
    }

    // 3b. Action: Call Connected (real conversation > 40s happened -> send Meta 'Contact')
    if (action === 'call_connected') {
      let { leadId, name, email, phone, country, metaLeadId, callSid, stage, durationSeconds } = body
      let resolvedMetaLeadId = metaLeadId || null
      let resolvedStage = stage || 'Connected'
      let resolvedDuration = typeof durationSeconds === 'number' ? durationSeconds : parseInt(String(durationSeconds || ''), 10) || 0
      let resolvedSid = callSid || ''

      if (leadId) {
        try {
          const [{ data: leadData }, { data: recentCall }] = await Promise.all([
            supabase
              .from('leads')
              .select('name, email, phone, country, stage, metadata')
              .eq('id', leadId)
              .maybeSingle(),
            supabase
              .from('activities')
              .select('outcome, text')
              .eq('lead', leadId)
              .eq('type', 'call')
              .order('time', { ascending: false })
              .limit(1)
              .maybeSingle(),
          ])

          if (leadData) {
            name = name || leadData.name
            email = email || leadData.email
            phone = phone || leadData.phone
            country = country || leadData.country
            resolvedStage = leadData.stage || resolvedStage
            resolvedMetaLeadId = resolvedMetaLeadId || extractMetaLeadIdFromMetadata(leadData.metadata)
          }

          if (recentCall?.text) {
            const sidMatch = recentCall.text.match(/\bCallSID:\s*([A-Za-z0-9_-]+)/i)?.[1]
            if (!resolvedSid && sidMatch) resolvedSid = sidMatch

            const durLine = recentCall.text.match(/Call Duration:\s*([^\n]+)/i)?.[1] || ''
            if (durLine && !durLine.toLowerCase().includes('machine') && !durLine.toLowerCase().includes('not answered')) {
              const mins = parseInt(durLine.match(/(\d+)\s*m/i)?.[1] || '0', 10)
              const secs = parseInt(durLine.match(/(\d+)\s*s/i)?.[1] || '0', 10)
              const parsedDur = mins * 60 + secs
              if (parsedDur > resolvedDuration) resolvedDuration = parsedDur
            }
          }
        } catch {}
      }

      if (resolvedDuration <= 40) {
        return NextResponse.json({
          success: true,
          skipped: true,
          durationSeconds: resolvedDuration,
          reason: `Talk duration (${resolvedDuration}s) must be over 40 seconds before signaling Meta CAPI Contact.`,
        })
      }

      const result = await sendMetaCrmEvent({
        eventName: 'Contact',
        leadId: resolvedMetaLeadId,
        crmLeadId: leadId,
        name,
        email,
        phone,
        country,
        stage: resolvedStage,
        eventId: resolvedSid ? `bw_call_${resolvedSid}_Contact` : undefined,
      })

      await logCapiAudit({
        leadId,
        eventName: 'Contact',
        stage: `Call Connected (${resolvedDuration}s)`,
        result,
      })

      return NextResponse.json(result)
    }

    // 4. Action: Backfill / Sync all existing Qualified & Enrolled leads to Meta CAPI
    if (action === 'sync_existing_qualified') {
      const check = await verifyMetaCapiConnection()
      if (!check.valid) {
        return NextResponse.json(
          {
            success: false,
            error: check.error || 'Meta Access Token is invalid or expired. Save a valid System User Token first.',
          },
          { status: 400 }
        )
      }

      const targetStages = [
        'Qualified',
        'Counselling done',
        'Future prospect',
        'Documents in progress',
        'Application submitted',
        'Offer received',
        'Enrolled',
      ]

      const { data: qualLeads, error: fetchErr } = await supabase
        .from('leads')
        .select('id, name, email, phone, country, stage, metadata, created_at')
        .in('stage', targetStages)
        .order('created_at', { ascending: false })
        .limit(200)

      if (fetchErr) {
        return NextResponse.json({ success: false, error: fetchErr.message }, { status: 500 })
      }

      const leadsToSend = qualLeads || []
      let synced = 0
      let failed = 0
      const errors: string[] = []
      const nowSecs = Math.floor(Date.now() / 1000)

      // Dispatch in controlled parallel chunks of 5
      for (let i = 0; i < leadsToSend.length; i += 5) {
        const chunk = leadsToSend.slice(i, i + 5)
        const results = await Promise.all(
          chunk.map(l => {
            const eventName = mapStageToMetaEvent(l.stage) || 'Qualified'
            const mLeadId = extractMetaLeadIdFromMetadata(l.metadata)
            return sendMetaCrmEvent({
              eventName,
              leadId: mLeadId,
              crmLeadId: l.id,
              name: l.name,
              email: l.email,
              phone: l.phone,
              country: l.country,
              stage: l.stage,
              eventTime: nowSecs,
              eventId: `bw_sync_${l.id}_${eventName}`,
            })
          })
        )
        results.forEach((r, idx) => {
          if (r.success) synced++
          else {
            failed++
            if (errors.length < 3 && r.error) errors.push(`${chunk[idx].name}: ${r.error}`)
          }
        })
      }

      await logCapiAudit({
        eventName: 'Qualified (Batch Backfill)',
        stage: `${synced}/${leadsToSend.length} Leads`,
        result: {
          success: failed === 0 && leadsToSend.length > 0,
          eventsReceived: synced,
          error: errors.join('; ') || (leadsToSend.length === 0 ? 'No Qualified/Enrolled leads found' : undefined),
        },
      })

      return NextResponse.json({
        success: failed === 0,
        totalEligible: leadsToSend.length,
        synced,
        failed,
        errors,
      })
    }

    return NextResponse.json({ error: 'Unknown action specified' }, { status: 400 })
  } catch (err: any) {
    console.error('[Meta CAPI Route Error]', err)
    return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 })
  }
}
