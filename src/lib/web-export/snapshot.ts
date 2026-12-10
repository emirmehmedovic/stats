import { createHmac, randomBytes } from 'node:crypto';

/**
 * Izvoz za javnu web stranicu (tuzla-airport.ba), ugovor Statistika → web v1
 * (web repo: docs/integrations/statistika-v1.md, ADR 004). Čiste funkcije bez baze.
 *
 * Raspored nosi SAMO planska polja. Putnici, teret, prtljag, load factor, registracija i posada
 * se nikad ne šalju po letu; javno ide samo mjesečni zbir putnika.
 */

export const TIME_ZONE = 'Europe/Sarajevo';

export interface ExportFlight {
  id: string;
  route: string;
  airline: { name: string; iataCode: string | null; icaoCode: string | null };
  arrivalAirport: { iataCode: string; name: string; city: string | null; country: string | null } | null;
  departureAirport: { iataCode: string; name: string; city: string | null; country: string | null } | null;
  operationType: { code: string } | null;
  arrivalFlightNumber: string | null;
  arrivalScheduledTime: Date | null;
  arrivalStatus: string;
  departureFlightNumber: string | null;
  departureScheduledTime: Date | null;
  departureStatus: string;
}

export interface ScheduleLeg {
  id: string;
  leg: 'ARR' | 'DEP';
  flightNumber: string;
  airline: { iata: string | null; icao: string | null; name: string };
  airport: { iata: string; name: string; city: string | null; country: string | null };
  scheduledAt: string;
  operationType: string | null;
  status: 'SCHEDULED' | 'CANCELLED';
}

/**
 * Druga strana rute za smjer: "TZL-XXX-TZL" → XXX; "XXX-TZL-YYY" → dolazak XXX, odlazak YYY;
 * "XXX-TZL" → dolazak XXX; "TZL-YYY" → odlazak YYY. Inače null.
 */
export function routeAirport(route: string, leg: 'ARR' | 'DEP'): string | null {
  const parts = route.trim().toUpperCase().split('-');
  if (parts.length === 3) {
    const [first, middle, last] = parts;
    if (first === 'TZL' && last === 'TZL') return middle ?? null;
    if (middle === 'TZL') return (leg === 'ARR' ? first : last) ?? null;
    return null;
  }
  if (parts.length === 2) {
    if (leg === 'ARR' && parts[1] === 'TZL') return parts[0] ?? null;
    if (leg === 'DEP' && parts[0] === 'TZL') return parts[1] ?? null;
  }
  return null;
}

const IATA_AIRPORT = /^[A-Z]{3}$/;
const IATA_AIRLINE = /^[A-Z0-9]{2,3}$/;
const ICAO_AIRLINE = /^[A-Z0-9]{3,4}$/;
const OPERATION = /^[A-Z_]{2,30}$/;

function leg(f: ExportFlight, kind: 'ARR' | 'DEP'): ScheduleLeg | null {
  const number = kind === 'ARR' ? f.arrivalFlightNumber : f.departureFlightNumber;
  const time = kind === 'ARR' ? f.arrivalScheduledTime : f.departureScheduledTime;
  if (!number || !time) return null;
  // dolazak: aerodrom polaska je arrivalAirport; polazak: odredište je departureAirport
  const ap = kind === 'ARR' ? f.arrivalAirport : f.departureAirport;
  const iata = (ap?.iataCode ?? routeAirport(f.route, kind) ?? '').toUpperCase();
  if (!IATA_AIRPORT.test(iata)) return null;
  const status = kind === 'ARR' ? f.arrivalStatus : f.departureStatus;
  const code = (v: string | null, re: RegExp) => (v && re.test(v.toUpperCase()) ? v.toUpperCase() : null);
  return {
    id: f.id,
    leg: kind,
    flightNumber: number.trim().toUpperCase().slice(0, 12),
    airline: {
      iata: code(f.airline.iataCode, IATA_AIRLINE),
      icao: code(f.airline.icaoCode, ICAO_AIRLINE),
      name: f.airline.name,
    },
    airport: {
      iata,
      name: ap?.name ?? ap?.city ?? iata,
      city: ap?.city ?? null,
      country: ap?.country ?? null,
    },
    scheduledAt: time.toISOString(),
    operationType: code(f.operationType?.code ?? null, OPERATION),
    status: status === 'CANCELLED' || status === 'NOT_OPERATED' ? 'CANCELLED' : 'SCHEDULED',
  };
}

/** Rotacija u Statistici → do dva zapisa (dolazak, polazak); let bez broja ili vremena se ne šalje. */
export function flightToLegs(f: ExportFlight): ScheduleLeg[] {
  return [leg(f, 'ARR'), leg(f, 'DEP')].filter((l): l is ScheduleLeg => l !== null);
}

export function dayInTimeZone(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function buildScheduleSnapshot(flights: ExportFlight[], from: string, to: string, now = new Date()) {
  const legs = flights
    .flatMap(flightToLegs)
    // web prima samo letove čiji je lokalni dan u prozoru
    .filter((l) => {
      const d = dayInTimeZone(new Date(l.scheduledAt));
      return d >= from && d <= to;
    });
  return { schema: 1 as const, from, to, generatedAt: now.toISOString(), flights: legs };
}

export interface TrafficFlight {
  date: Date;
  route: string;
  airline: { name: string; iataCode: string | null; icaoCode: string | null };
  operationType: { code: string } | null;
  arrivalAirport: ExportFlight['arrivalAirport'];
  departureAirport: ExportFlight['departureAirport'];
  arrivalFlightNumber: string | null;
  arrivalScheduledTime: Date | null;
  arrivalStatus: string;
  arrivalPassengers: number | null;
  arrivalInfants: number | null;
  arrivalFerryIn: boolean;
  departureFlightNumber: string | null;
  departureScheduledTime: Date | null;
  departureStatus: string;
  departurePassengers: number | null;
  departureInfants: number | null;
  departureFerryOut: boolean;
}

export interface TrafficRecord {
  year: number;
  month: number;
  category: 'SCHEDULED' | 'NON_SCHEDULED';
  airline: { name: string; iata: string | null; icao: string | null };
  airport: { iata: string; name: string; city: string | null; country: string | null };
  arrivals: { passengers: number; operations: number };
  departures: { passengers: number; operations: number };
}

const NOT_FLOWN = new Set(['CANCELLED', 'NOT_OPERATED']);

/** Wizz Air varijante (W6, W4, 5W, W9...) su na Pregledu jedna aviokompanija - isto i na webu. */
function publicAirline(a: TrafficFlight['airline']): TrafficRecord['airline'] {
  if (/wizz\s*air/i.test(a.name)) return { name: 'Wizz Air', iata: 'W6', icao: 'WZZ' };
  const code = (v: string | null, re: RegExp) => (v && re.test(v.toUpperCase()) ? v.toUpperCase() : null);
  return { name: a.name.trim(), iata: code(a.iataCode, IATA_AIRLINE), icao: code(a.icaoCode, ICAO_AIRLINE) };
}

/**
 * Javni pregled prometa (Pregled u Statistici bez load factora, tačnosti, prtljaga i tereta):
 * mjesec × kategorija × aviokompanija × aerodrom, odvojeno dolasci i odlasci.
 * - putnici = putnici + bebe, bez ferry smjera (isto kao Pregled i godišnji izvještaj)
 * - operacija = smjer koji postoji (broj leta, vrijeme ili putnici) i nije otkazan / neobavljen
 * - kategorija: kod vrste operacije SCHEDULED (ili bez vrste) = redovni, sve ostalo = vanredni
 * - aerodrom: za dolazak polazište (arrivalAirport), za odlazak odredište (departureAirport), inače iz rute
 * Mjesec je lokalni datum leta (`date`, UTC ponoć lokalnog dana).
 */
export function buildTrafficRecords(flights: TrafficFlight[]): TrafficRecord[] {
  const out = new Map<string, TrafficRecord>();
  for (const f of flights) {
    const year = f.date.getUTCFullYear();
    const month = f.date.getUTCMonth() + 1;
    const code = f.operationType?.code?.toUpperCase() || 'SCHEDULED';
    const category = code === 'SCHEDULED' ? 'SCHEDULED' : 'NON_SCHEDULED';
    const airline = publicAirline(f.airline);
    for (const kind of ['ARR', 'DEP'] as const) {
      const arr = kind === 'ARR';
      const number = arr ? f.arrivalFlightNumber : f.departureFlightNumber;
      const time = arr ? f.arrivalScheduledTime : f.departureScheduledTime;
      const status = arr ? f.arrivalStatus : f.departureStatus;
      const ferry = arr ? f.arrivalFerryIn : f.departureFerryOut;
      const pax = ferry
        ? 0
        : ((arr ? f.arrivalPassengers : f.departurePassengers) ?? 0) +
          ((arr ? f.arrivalInfants : f.departureInfants) ?? 0);
      const exists = Boolean(number || time || pax > 0);
      if (!exists) continue;
      const operation = NOT_FLOWN.has(status) ? 0 : 1;
      if (operation === 0 && pax === 0) continue;
      const ap = arr ? f.arrivalAirport : f.departureAirport;
      const iata = (ap?.iataCode ?? routeAirport(f.route, kind) ?? '').toUpperCase();
      if (!IATA_AIRPORT.test(iata)) continue;
      const key = [year, month, category, airline.name.toUpperCase(), iata].join('|');
      const r =
        out.get(key) ??
        ({
          year,
          month,
          category,
          airline,
          airport: { iata, name: ap?.name ?? ap?.city ?? iata, city: ap?.city ?? null, country: ap?.country ?? null },
          arrivals: { passengers: 0, operations: 0 },
          departures: { passengers: 0, operations: 0 },
        } satisfies TrafficRecord);
      const side = arr ? r.arrivals : r.departures;
      side.passengers += pax;
      side.operations += operation;
      out.set(key, r);
    }
  }
  return [...out.values()].sort(
    (a, b) => a.year - b.year || a.month - b.month || a.airline.name.localeCompare(b.airline.name) || a.airport.iata.localeCompare(b.airport.iata),
  );
}

/** Prvi mjesec prozora: januar prethodne godine (u odnosu na zadnji poslani dan). */
export function trafficWindowStart(through: string, fromYear?: number): string {
  const year = fromYear ?? Number(through.slice(0, 4)) - 1;
  return `${year}-01`;
}

export function buildTrafficSnapshot(flights: TrafficFlight[], from: string, through: string, now = new Date()) {
  return {
    schema: 1 as const,
    from,
    through,
    generatedAt: now.toISOString(),
    records: buildTrafficRecords(flights),
  };
}

/** Potpis: hex(HMAC-SHA256(tajna, timestamp + "." + nonce + "." + tijelo)). */
export function signHeaders(secret: string, body: string, now = Date.now()) {
  const timestamp = String(Math.floor(now / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', secret).update(`${timestamp}.${nonce}.`).update(body).digest('hex');
  return {
    'x-aerodrom-timestamp': timestamp,
    'x-aerodrom-nonce': nonce,
    'x-aerodrom-signature': signature,
  };
}
