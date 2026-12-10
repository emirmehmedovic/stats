import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import {
  buildScheduleSnapshot,
  flightToLegs,
  buildTrafficRecords,
  trafficWindowStart,
  type TrafficFlight,
  routeAirport,
  signHeaders,
  type ExportFlight,
} from '../src/lib/web-export/snapshot';

const base: ExportFlight = {
  id: 'clx1',
  route: 'TZL-MMX-TZL',
  airline: { name: 'Wizz Air', iataCode: 'W6', icaoCode: 'WZZ' },
  arrivalAirport: { iataCode: 'MMX', name: 'Malmö Airport', city: 'Malmö', country: 'Sweden' },
  departureAirport: { iataCode: 'MMX', name: 'Malmö Airport', city: 'Malmö', country: 'Sweden' },
  operationType: { code: 'SCHEDULED' },
  arrivalFlightNumber: 'W6 4302',
  arrivalScheduledTime: new Date('2026-12-10T12:50:00Z'),
  arrivalStatus: 'SCHEDULED',
  departureFlightNumber: 'w6 4301 ',
  departureScheduledTime: new Date('2026-12-10T13:35:00Z'),
  departureStatus: 'CANCELLED',
};

test('rotacija daje dolazak i polazak; otkazan smjer je CANCELLED', () => {
  const legs = flightToLegs(base);
  assert.deepEqual(
    legs.map((l) => [l.id, l.leg, l.flightNumber, l.airport.iata, l.status]),
    [
      ['clx1', 'ARR', 'W6 4302', 'MMX', 'SCHEDULED'],
      ['clx1', 'DEP', 'W6 4301', 'MMX', 'CANCELLED'],
    ],
  );
});

test('samo planska polja - nikad putnici, teret ni registracija', () => {
  const withPrivate = { ...base, arrivalPassengers: 180, registration: 'HA-LXA', departureCargo: 500 };
  const text = JSON.stringify(flightToLegs(withPrivate as ExportFlight));
  for (const f of ['180', 'HA-LXA', 'passengers', 'cargo', 'registration']) {
    assert.equal(text.includes(f), false, f);
  }
});

test('aerodrom iz rute kad veza na aerodrom nedostaje; let bez broja ili vremena se preskače', () => {
  assert.equal(routeAirport('TZL-DTM-TZL', 'ARR'), 'DTM');
  assert.equal(routeAirport('BSL-TZL-AYT', 'ARR'), 'BSL');
  assert.equal(routeAirport('BSL-TZL-AYT', 'DEP'), 'AYT');
  assert.equal(routeAirport('TZL-AYT', 'ARR'), null);
  const legs = flightToLegs({ ...base, arrivalAirport: null, departureFlightNumber: null });
  assert.equal(legs.length, 1);
  assert.equal(legs[0]!.airport.iata, 'MMX');
});

test('prozor po lokalnom danu: let u 23:30 UTC je sljedeći dan u Tuzli', () => {
  const late = { ...base, arrivalScheduledTime: new Date('2026-12-10T23:30:00Z'), departureFlightNumber: null };
  assert.equal(buildScheduleSnapshot([late], '2026-12-10', '2026-12-10').flights.length, 0);
  assert.equal(buildScheduleSnapshot([late], '2026-12-11', '2026-12-11').flights.length, 1);
});

const traffic: TrafficFlight = {
  date: new Date('2026-11-05T00:00:00Z'),
  route: 'TZL-MMX-TZL',
  airline: { name: 'Wizz Air Malta', iataCode: 'W4', icaoCode: 'WMT' },
  operationType: { code: 'SCHEDULED' },
  arrivalAirport: base.arrivalAirport,
  departureAirport: base.departureAirport,
  arrivalFlightNumber: 'W4 1',
  arrivalScheduledTime: new Date('2026-11-05T10:00:00Z'),
  arrivalStatus: 'OPERATED',
  arrivalPassengers: 170,
  arrivalInfants: 2,
  arrivalFerryIn: false,
  departureFlightNumber: 'W4 2',
  departureScheduledTime: new Date('2026-11-05T11:00:00Z'),
  departureStatus: 'OPERATED',
  departurePassengers: 175,
  departureInfants: 1,
  departureFerryOut: false,
};

test('pregled: putnici + bebe bez ferry, otkazan smjer nije operacija, Wizz varijante su jedna', () => {
  const ferry = { ...traffic, airline: { name: 'Wizz Air', iataCode: 'W6', icaoCode: 'WZZ' }, arrivalFerryIn: true, departureStatus: 'CANCELLED', departurePassengers: 0, departureInfants: 0 };
  const records = buildTrafficRecords([traffic, ferry]);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0], {
    year: 2026,
    month: 11,
    category: 'SCHEDULED',
    airline: { name: 'Wizz Air', iata: 'W6', icao: 'WZZ' },
    airport: { iata: 'MMX', name: 'Malmö Airport', city: 'Malmö', country: 'Sweden' },
    // ferry dolazak: operacija da, putnici ne; otkazan odlazak: ništa
    arrivals: { passengers: 172, operations: 2 },
    departures: { passengers: 176, operations: 1 },
  });
});

test('pregled: vanredni letovi odvojeno, aerodrom po smjeru', () => {
  const charter = {
    ...traffic,
    airline: { name: 'Air Charter', iataCode: null, icaoCode: null },
    operationType: { code: 'CHARTER' },
    route: 'BSL-TZL-AYT',
    arrivalAirport: { iataCode: 'BSL', name: 'Basel', city: 'Basel', country: 'Switzerland' },
    departureAirport: null,
  };
  const records = buildTrafficRecords([charter]);
  assert.deepEqual(
    records.map((r) => [r.category, r.airport.iata, r.arrivals.operations, r.departures.operations]),
    [
      ['NON_SCHEDULED', 'AYT', 0, 1], // odlazak bez veze: odredište iz rute
      ['NON_SCHEDULED', 'BSL', 1, 0],
    ],
  );
  assert.equal(trafficWindowStart('2026-12-08'), '2025-01');
  assert.equal(trafficWindowStart('2026-01-01', 2015), '2015-01');
});

test('potpis odgovara provjeri na webu', () => {
  const body = '{"schema":1}';
  const h = signHeaders('s'.repeat(40), body);
  const expected = createHmac('sha256', 's'.repeat(40))
    .update(`${h['x-aerodrom-timestamp']}.${h['x-aerodrom-nonce']}.${body}`)
    .digest('hex');
  assert.equal(h['x-aerodrom-signature'], expected);
});
