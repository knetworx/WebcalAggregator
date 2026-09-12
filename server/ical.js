/**
 * Minimal iCalendar (RFC 5545) utilities: unfolding, component extraction and merging.
 * We deliberately do not fully parse events; we treat each top-level component as an
 * opaque block of lines and only inspect the handful of properties we need (UID,
 * RECURRENCE-ID, TZID, SUMMARY). That keeps everything the upstream feed emitted intact.
 */

const CRLF = '\r\n';

/** Split raw text into unfolded content lines. */
export function unfold(text) {
  const raw = text.replace(/\r\n|\r|\n/g, '\n').split('\n');
  const out = [];
  for (const line of raw) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length) {
      out.push(line);
    }
  }
  return out;
}

/** Fold a content line at 75 octets per RFC 5545 §3.1. */
export function fold(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let start = 0;
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    // never split a UTF-8 sequence: back up while the byte is a continuation byte
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    parts.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
    limit = 74; // subsequent lines carry a leading space
  }
  return parts.join(CRLF + ' ');
}

/** Split a content line into { name, params, value }. Handles ':' inside quoted params. */
export function splitProperty(line) {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (c === ':' && !inQuotes) {
      const head = line.slice(0, i);
      const semi = head.indexOf(';');
      const name = (semi === -1 ? head : head.slice(0, semi)).toUpperCase();
      const params = semi === -1 ? '' : head.slice(semi);
      return { name, params, value: line.slice(i + 1) };
    }
  }
  return { name: line.toUpperCase(), params: '', value: '' };
}

function findProperty(lines, propName) {
  for (let i = 0; i < lines.length; i++) {
    const p = splitProperty(lines[i]);
    if (p.name === propName) return { index: i, ...p };
  }
  return null;
}

export function escapeText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function unescapeText(value) {
  return value.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

/**
 * Parse an ICS document into its top-level components.
 * Returns { name, timezones: Map<tzid, lines[]>, components: [{type, uid, recurrenceId, lines}] }.
 */
export function parseCalendar(text) {
  const lines = unfold(text);
  const result = { name: null, timezones: new Map(), components: [] };
  let depth = 0;
  let current = null; // { type, lines }
  let nested = 0;

  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper.startsWith('BEGIN:')) {
      const type = upper.slice(6).trim();
      if (current) {
        nested++;
        current.lines.push(line);
      } else if (type === 'VCALENDAR') {
        depth++;
      } else {
        // VEVENT, VTODO, VJOURNAL, VFREEBUSY, VTIMEZONE or anything else: opaque block
        current = { type, lines: [line] };
      }
      continue;
    }
    if (upper.startsWith('END:')) {
      const type = upper.slice(4).trim();
      if (current) {
        current.lines.push(line);
        if (nested > 0) {
          nested--;
        } else if (type === current.type) {
          finishComponent(result, current);
          current = null;
        }
      } else if (type === 'VCALENDAR') {
        depth = Math.max(0, depth - 1);
      }
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else if (depth >= 1) {
      const p = splitProperty(line);
      if (p.name === 'X-WR-CALNAME' && !result.name) result.name = unescapeText(p.value);
    }
  }
  if (current) finishComponent(result, current); // tolerate truncated feeds
  return result;
}

function finishComponent(result, comp) {
  if (comp.type === 'VTIMEZONE') {
    const tz = findProperty(comp.lines, 'TZID');
    const tzid = tz ? tz.value.trim() : `tz-${result.timezones.size}`;
    if (!result.timezones.has(tzid)) result.timezones.set(tzid, comp.lines);
    return;
  }
  const uid = findProperty(comp.lines, 'UID');
  const rid = findProperty(comp.lines, 'RECURRENCE-ID');
  result.components.push({
    type: comp.type,
    uid: uid ? uid.value.trim() : null,
    recurrenceId: rid ? `${rid.params}:${rid.value.trim()}` : '',
    lines: comp.lines,
  });
}

/** Return a copy of the component lines with the UID replaced (or added). */
function withUid(lines, newUid) {
  const out = lines.slice();
  const uid = findProperty(out, 'UID');
  if (uid) out[uid.index] = `UID:${newUid}`;
  else out.splice(1, 0, `UID:${newUid}`);
  return out;
}

/** Prepend a prefix to the SUMMARY of a component (adds SUMMARY if missing). */
function withSummaryPrefix(lines, prefix) {
  if (!prefix) return lines;
  const out = lines.slice();
  const s = findProperty(out, 'SUMMARY');
  if (s) out[s.index] = `SUMMARY${s.params}:${escapeText(prefix)}${s.value}`;
  else out.splice(1, 0, `SUMMARY:${escapeText(prefix)}`);
  return out;
}

/**
 * Merge multiple parsed calendars into one ICS document.
 * @param {object} opts
 * @param {string} opts.name             Calendar display name (X-WR-CALNAME)
 * @param {string} [opts.description]
 * @param {Array<{id:string, prefix?:string, calendar:ReturnType<typeof parseCalendar>|null}>} opts.sources
 * @param {string} [opts.prodId]
 */
export function mergeCalendars({ name, description, sources, prodId = '-//WebcalAggregator//EN' }) {
  const timezones = new Map();
  const seen = new Set();
  const components = [];

  for (const src of sources) {
    const cal = src.calendar;
    if (!cal) continue;
    for (const [tzid, lines] of cal.timezones) {
      if (!timezones.has(tzid)) timezones.set(tzid, lines);
    }
    for (const comp of cal.components) {
      let uid = comp.uid || `${src.id}-${components.length}@webcal-aggregator`;
      let lines = comp.lines;
      if (!comp.uid) lines = withUid(lines, uid);
      let key = `${uid} ${comp.recurrenceId}`;
      if (seen.has(key)) {
        // Same UID from another source: namespace it so Google Calendar keeps both.
        uid = `${uid}-${src.id}`;
        key = `${uid} ${comp.recurrenceId}`;
        if (seen.has(key)) continue; // exact duplicate within the same source
        lines = withUid(lines, uid);
      }
      seen.add(key);
      components.push(withSummaryPrefix(lines, src.prefix));
    }
  }

  const out = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
    'X-PUBLISHED-TTL:PT1H',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ];
  if (description) out.push(`X-WR-CALDESC:${escapeText(description)}`);
  for (const lines of timezones.values()) out.push(...lines);
  for (const lines of components) out.push(...lines);
  out.push('END:VCALENDAR');
  return out.map(fold).join(CRLF) + CRLF;
}

/** Count VEVENTs in a parsed calendar (handy for status reporting). */
export function countEvents(calendar) {
  return calendar.components.filter((c) => c.type === 'VEVENT').length;
}
