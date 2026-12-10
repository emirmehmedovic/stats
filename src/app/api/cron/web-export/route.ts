import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { pushScheduleToWeb, pushTrafficToWeb } from '@/lib/web-export/push';

// Slanje na web stranicu aerodroma (docs/integrations/statistika-v1.md u web projektu):
//   POST /api/cron/web-export                  - raspored (90 dana), npr. svaki sat `15 * * * *`
//   POST /api/cron/web-export?pregled=1        - pregled prometa zaključno sa jučer, dnevno `17 0 * * *`
//   POST /api/cron/web-export?pregled=1&od=2015 - jednokratno punjenje starijih godina
// Zaglavlje "Authorization: Bearer $CRON_SECRET". Bez CRON_SECRET ruta vraća 404.
function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function POST(request: NextRequest) {
  if (!process.env.CRON_SECRET) return new NextResponse(null, { status: 404 });
  if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const od = params.get('od');
  const fromYear = od && /^(20\d{2})$/.test(od) ? Number(od) : undefined;
  if (od && fromYear === undefined) return NextResponse.json({ error: 'od = godina (npr. 2015)' }, { status: 400 });
  try {
    const traffic = params.get('pregled') === '1' ? await pushTrafficToWeb({ fromYear }) : null;
    const schedule = traffic ? null : await pushScheduleToWeb();
    // 'disabled' i 'no-data' nisu greška; odbijanje ili pad weba jeste
    const failed = [schedule, traffic].some((r) => r && !r.sent && !r.reason);
    return NextResponse.json({ schedule, traffic }, { status: failed ? 502 : 200 });
  } catch (error) {
    console.error('[web-export] greška:', error);
    return NextResponse.json({ error: 'Izvoz nije uspio.' }, { status: 500 });
  }
}
