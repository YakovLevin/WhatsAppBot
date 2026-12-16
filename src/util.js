const { TIMEZONE } = require('./config');

// "972501234567:12@s.whatsapp.net" -> "972501234567"
function jidUser(jid) {
  return typeof jid === 'string' ? jid.split('@')[0].split(':')[0] : '';
}

function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

// Local calendar day and hour in the configured timezone.
function localParts(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TIMEZONE,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', hourCycle: 'h23'
    }).formatToParts(date).map(part => [part.type, part.value])
  );

  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour)
  };
}

// Unix seconds -> local "YYYY-MM-DD HH:MM".
function fmtTime(seconds) {
  return new Date(seconds * 1000)
    .toLocaleString('sv-SE', { timeZone: TIMEZONE })
    .slice(0, 16);
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

// Milliseconds the configured timezone is ahead of UTC at the given moment.
function zoneOffsetMs(utcMs) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIMEZONE, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(utcMs)).map(part => [part.type, part.value])
  );
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - utcMs;
}

// Local "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" -> unix seconds, or null if not a date.
// A bare date means the start of that day, or its end when endOfDay is set.
function localToSeconds(text, endOfDay = false) {
  const m = String(text || '').trim()
    .match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return null;

  const [, y, mo, d, h, mi] = m.map(Number);
  const hasTime = m[4] !== undefined;
  const asUtc = Date.UTC(
    y, mo - 1, d,
    hasTime ? h : (endOfDay ? 23 : 0),
    hasTime ? mi : (endOfDay ? 59 : 0),
    !hasTime && endOfDay ? 59 : 0
  );
  return Math.floor((asUtc - zoneOffsetMs(asUtc)) / 1000);
}

module.exports = { jidUser, stripAnsi, localParts, fmtTime, nowSeconds, localToSeconds };
