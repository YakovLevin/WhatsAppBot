// WhatsApp tags (@mentions). A real tag is the text "@<digits>" plus the
// person's JID in contextInfo.mentionedJid; the text alone notifies no one.
const { db, q } = require('./db');
const { TRIGGER } = require('./config');
const { jidUser } = require('./util');

// The latest name of everyone who wrote in this chat: Map<jid, name>.
const peopleStatement = db.prepare(
  "SELECT sender_id, sender FROM messages WHERE chat=? AND sender_id NOT IN ('bot','me') ORDER BY time, rowid"
);

function peopleOf(chat) {
  const people = new Map();
  for (const row of peopleStatement.all(chat)) people.set(row.sender_id, row.sender);
  return people;
}

function botUsers(sock) {
  return new Set([jidUser(sock.user?.id), jidUser(sock.user?.lid)].filter(Boolean));
}

// JIDs tagged in an incoming message.
function mentionedJids(content) {
  const context =
    content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo;
  return Array.isArray(context?.mentionedJid) ? context.mentionedJid : [];
}

function mentionsBot(sock, mentioned) {
  const bot = botUsers(sock);
  return mentioned.some(jid => bot.has(jidUser(jid)));
}

// Incoming text: "@11111111111111" -> "@סרגיי" (the bot), "@22222222222222" -> "@Dana",
// so the model and the stored history see names instead of numbers.
function namesForTags(sock, chat, text, mentioned) {
  if (!mentioned.length) return text;

  const names = new Map();
  for (const [jid, name] of peopleOf(chat)) names.set(jidUser(jid), name);
  for (const user of botUsers(sock)) names.set(user, TRIGGER);

  return text.replace(/@(\d{5,})/g, (match, digits) =>
    names.has(digits) ? `@${names.get(digits)}` : match
  );
}

const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Outgoing reply: "@Dana Cohen" or "@דנה" (a known nickname) becomes a real tag.
// Returns the text to send and the JIDs to put in `mentions`.
function tagsForNames(chat, reply) {
  const people = peopleOf(chat);
  if (!people.size || !reply.includes('@')) return { text: reply, mentions: [] };

  // Every way to write each person: WhatsApp name, its digits, nicknames.
  const forms = [];
  const jidByName = new Map();
  for (const [jid, name] of people) {
    forms.push({ form: name, jid });
    forms.push({ form: jidUser(jid), jid });
    jidByName.set(name.toLowerCase(), jid);
  }
  for (const { alias, name } of q.allAliases.all()) {
    const jid = jidByName.get(name.toLowerCase());
    if (jid) forms.push({ form: alias, jid });
  }
  forms.sort((a, b) => b.form.length - a.form.length);   // longest name first

  const pattern = new RegExp(
    `@(${forms.map(f => escapeRegex(f.form)).join('|')})(?![\\p{L}\\p{N}])`, 'giu'
  );
  const byForm = new Map(forms.map(f => [f.form.toLowerCase(), f.jid]));
  const mentions = new Set();

  const text = reply.replace(pattern, (match, form) => {
    const jid = byForm.get(form.toLowerCase());
    if (!jid) return match;
    mentions.add(jid);
    return `@${jidUser(jid)}`;
  });

  return { text, mentions: [...mentions] };
}

module.exports = { mentionedJids, mentionsBot, namesForTags, tagsForNames };
