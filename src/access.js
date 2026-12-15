const { OWNER_PHONE, OWNER_LIDS, DIRECT_ALLOW } = require('./config');
const { jidUser } = require('./util');

// True if any id attached to the message matches the given phones / LIDs.
// Compares exact digits only, never substrings or display names.
function senderMatches(key, phones, lids) {
  const candidates = [
    key.remoteJid, key.remoteJidAlt, key.participant, key.participantAlt
  ].filter(Boolean);

  return candidates.some(jid => {
    const user = jidUser(jid);

    if (jid.endsWith('@s.whatsapp.net')) {
      return typeof phones === 'string' ? user === phones : phones.has(user);
    }
    if (jid.endsWith('@lid')) return lids.has(user);
    return false;
  });
}

// The owner, writing in a one-to-one chat (never in a group, never from the bot itself).
function isOwner(key) {
  if (key.fromMe) return false;
  if (!key.remoteJid || key.remoteJid.endsWith('@g.us')) return false;
  return senderMatches(key, OWNER_PHONE, OWNER_LIDS);
}

// Owner or someone on the DIRECT_ALLOW list.
function isAllowedDirect(key) {
  if (isOwner(key)) return true;
  return senderMatches(key, DIRECT_ALLOW, DIRECT_ALLOW);
}

module.exports = { isOwner, isAllowedDirect };
