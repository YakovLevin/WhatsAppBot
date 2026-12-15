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

module.exports = { jidUser, stripAnsi, localParts, fmtTime, nowSeconds };
