import { NextRequest, NextResponse } from 'next/server'
import { syncCallHippoCalls } from '@/lib/callhippoSync'

export const dynamic = 'force-dynamic'

async function handleSync(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const force = searchParams.get('force') === '1' || searchParams.get('force') === 'true'
    const daysParam = parseInt(searchParams.get('days') || '1', 10)
    const daysBack = isNaN(daysParam) ? 1 : Math.max(1, Math.min(7, daysParam))

    const result = await syncCallHippoCalls({ force, daysBack })
    return NextResponse.json(result, { status: result.success ? 200 : 500 })
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'CallHippo sync failed' },
      { status: 500 }
    )
  }
}

export async function GET(request: NextRequest) {
  return handleSync(request)
}

export async function POST(request: NextRequest) {
  return handleSync(request)
}
