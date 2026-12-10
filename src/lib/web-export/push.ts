import { prisma } from '@/lib/prisma';
import { getTodayDateString, startOfDayUtc, endOfDayUtc } from '@/lib/dates';
import {
  buildScheduleSnapshot,
  buildTrafficSnapshot,
  shiftDay,
  signHeaders,
  trafficWindowStart,
} from './snapshot';

/**
 * Slanje rasporeda i pregleda prometa web stranici (S05-T05 web projekta).
 * Uključuje se sa WEB_INGEST_BASE_URL (npr. https://tuzla-airport.ba) i WEB_INGEST_SECRET
 * (isto kao STATISTIKA_INGEST_SECRET na webu); bez njih ne radi ništa.
 */

export const SCHEDULE_AHEAD_DAYS = 90;
const TIMEOUT_MS = 30_000;

type PushResult = { sent: boolean; status?: number; records?: number; reason?: string };

async function post(path: string, payload: unknown): Promise<PushResult> {
  const base = process.env.WEB_INGEST_BASE_URL;
  const secret = process.env.WEB_INGEST_SECRET;
  if (!base || !secret) return { sent: false, reason: 'disabled' };
  const body = JSON.stringify(payload);
  const res = await fetch(new URL(path, base), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(process.env.WEB_INGEST_DRY_RUN === '1' ? { 'x-aerodrom-dry-run': '1' } : {}),
      ...signHeaders(secret, body),
    },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { sent: res.status === 202, status: res.status };
}

/** Plan od danas do danas + 90 dana. */
export async function pushScheduleToWeb(now = new Date()): Promise<PushResult> {
  const from = getTodayDateString();
  const to = shiftDay(from, SCHEDULE_AHEAD_DAYS);
  const flights = await prisma.flight.findMany({
    // vremena leta mogu preći ponoć - dan više na oba kraja, filter po lokalnom danu je u snapshot.ts
    where: { date: { gte: startOfDayUtc(shiftDay(from, -1)), lte: endOfDayUtc(shiftDay(to, 1)) } },
    select: {
      id: true,
      route: true,
      airline: { select: { name: true, iataCode: true, icaoCode: true } },
      arrivalAirport: { select: { iataCode: true, name: true, city: true, country: true } },
      departureAirport: { select: { iataCode: true, name: true, city: true, country: true } },
      operationType: { select: { code: true } },
      arrivalFlightNumber: true,
      arrivalScheduledTime: true,
      arrivalStatus: true,
      departureFlightNumber: true,
      departureScheduledTime: true,
      departureStatus: true,
    },
  });
  const snapshot = buildScheduleSnapshot(flights, from, to, now);
  const r = await post('/api/integracije/statistika/v1/raspored', snapshot);
  return { ...r, records: snapshot.flights.length };
}

/**
 * Pregled prometa (putnici i operacije po mjesecu, aviokompaniji i aerodromu) od januara prethodne
 * godine zaključno sa jučer. Šalje ga dnevni cron poslije ponoći; web zamjenjuje sve mjesece u prozoru.
 * `fromYear` služi za jednokratno punjenje starijih godina (npr. 2015).
 */
export async function pushTrafficToWeb(opts: { fromYear?: number } = {}, now = new Date()): Promise<PushResult> {
  const through = shiftDay(getTodayDateString(), -1);
  const from = trafficWindowStart(through, opts.fromYear);
  const flights = await prisma.flight.findMany({
    where: { date: { gte: startOfDayUtc(`${from}-01`), lte: endOfDayUtc(through) } },
    select: {
      date: true,
      route: true,
      airline: { select: { name: true, iataCode: true, icaoCode: true } },
      operationType: { select: { code: true } },
      arrivalAirport: { select: { iataCode: true, name: true, city: true, country: true } },
      departureAirport: { select: { iataCode: true, name: true, city: true, country: true } },
      arrivalFlightNumber: true,
      arrivalScheduledTime: true,
      arrivalStatus: true,
      arrivalPassengers: true,
      arrivalInfants: true,
      arrivalFerryIn: true,
      departureFlightNumber: true,
      departureScheduledTime: true,
      departureStatus: true,
      departurePassengers: true,
      departureInfants: true,
      departureFerryOut: true,
    },
  });
  const snapshot = buildTrafficSnapshot(flights, from, through, now);
  if (snapshot.records.length === 0) return { sent: false, reason: 'no-data' };
  const r = await post('/api/integracije/statistika/v1/pregled', snapshot);
  return { ...r, records: snapshot.records.length };
}

let pending: ReturnType<typeof setTimeout> | null = null;

/**
 * Poslije uvoza ili izmjene rasporeda: slanje za 30 s (više izmjena zaredom = jedno slanje).
 * Greška ne utiče na uvoz - dnevni cron (/api/cron/web-export) šalje ponovo.
 */
export function scheduleWebExport(): void {
  if (!process.env.WEB_INGEST_BASE_URL || !process.env.WEB_INGEST_SECRET) return;
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    pushScheduleToWeb().catch((error) => console.error('[web-export] raspored nije poslan:', error));
  }, 30_000);
}
