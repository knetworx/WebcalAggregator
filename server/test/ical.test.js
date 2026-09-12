import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unfold, fold, splitProperty, parseCalendar, mergeCalendars, countEvents } from '../ical.js';

const feedA = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//TeamSnap//EN',
  'X-WR-CALNAME:Ice Wolves',
  'BEGIN:VTIMEZONE',
  'TZID:America/Vancouver',
  'BEGIN:STANDARD',
  'DTSTART:19701101T020000',
  'TZOFFSETFROM:-0700',
  'TZOFFSETTO:-0800',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:game-1@teamsnap',
  'DTSTART;TZID=America/Vancouver:20260915T203000',
  'DTEND;TZID=America/Vancouver:20260915T220000',
  'SUMMARY:Ice Wolves vs Rockets',
  'BEGIN:VALARM',
  'TRIGGER:-PT30M',
  'ACTION:DISPLAY',
  'END:VALARM',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const feedB = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VTIMEZONE',
  'TZID:America/Vancouver',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'UID:physio-77',
  'DTSTART:20260920T170000Z',
  'SUMMARY:Physio - knee',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:game-1@teamsnap',
  'DTSTART:20260921T170000Z',
  'SUMMARY:Colliding UID from another feed',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART:20260922T170000Z',
  'SUMMARY:No UID at all',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\n');

test('unfold joins continuation lines and tolerates LF/CRLF', () => {
  const lines = unfold('A:1\r\n b\n\tc\nB:2\r\n');
  assert.deepEqual(lines, ['A:1bc', 'B:2']);
});

test('fold wraps at 75 octets without splitting UTF-8 sequences', () => {
  const long = 'SUMMARY:' + 'é'.repeat(60); // 2 bytes each => 128 bytes
  const folded = fold(long);
  for (const part of folded.split('\r\n')) assert.ok(Buffer.byteLength(part) <= 75);
  assert.equal(unfold(folded)[0], long);
});

test('splitProperty respects colons inside quoted params', () => {
  const p = splitProperty('ATTENDEE;CN="Doe, John: PhD";ROLE=REQ:mailto:john@example.com');
  assert.equal(p.name, 'ATTENDEE');
  assert.equal(p.params, ';CN="Doe, John: PhD";ROLE=REQ');
  assert.equal(p.value, 'mailto:john@example.com');
});

test('parseCalendar extracts name, timezones and events (nested VALARM intact)', () => {
  const cal = parseCalendar(feedA);
  assert.equal(cal.name, 'Ice Wolves');
  assert.equal(cal.timezones.size, 1);
  assert.equal(countEvents(cal), 1);
  assert.ok(cal.components[0].lines.includes('BEGIN:VALARM'));
  assert.equal(cal.components[0].uid, 'game-1@teamsnap');
});

test('mergeCalendars dedupes timezones, namespaces colliding UIDs, applies prefixes', () => {
  const ics = mergeCalendars({
    name: 'Hockey & Health',
    sources: [
      { id: 'aaaa', prefix: '', calendar: parseCalendar(feedA) },
      { id: 'bbbb', prefix: '[Health] ', calendar: parseCalendar(feedB) },
      { id: 'cccc', prefix: '', calendar: null }, // failed source is skipped
    ],
  });
  const lines = unfold(ics);
  assert.equal(lines.filter((l) => l === 'BEGIN:VTIMEZONE').length, 1);
  assert.equal(lines.filter((l) => l === 'BEGIN:VEVENT').length, 4);
  assert.ok(lines.includes('X-WR-CALNAME:Hockey & Health'));
  assert.ok(lines.includes('UID:game-1@teamsnap'));
  assert.ok(lines.includes('UID:game-1@teamsnap-bbbb'));
  assert.ok(lines.includes('SUMMARY:[Health] Physio - knee'));
  assert.ok(lines.includes('SUMMARY:Ice Wolves vs Rockets'));
  assert.ok(lines.some((l) => /^UID:bbbb-\d+@webcal-aggregator$/.test(l)));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!ics.includes('\n\n'), 'no blank lines');
});

test('mergeCalendars escapes special characters in the calendar name', () => {
  const ics = mergeCalendars({ name: 'Nick; hockey, etc', sources: [] });
  assert.ok(ics.includes('X-WR-CALNAME:Nick\\; hockey\\, etc'));
});
