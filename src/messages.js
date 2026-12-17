const { q, storeMessage } = require('./db');
const {
  TRIGGER, BOT_PHONE, COMMAND_PREFIX, COMMANDS_ENABLED, MAX_MESSAGE_CHARACTERS
} = require('./config');
const { isOwner, isAllowedDirect } = require('./access');
const { handleCommand } = require('./commands');
const { askAI, buildReplyPrompt, SKIP_TOKEN } = require('./ai');
const { jidUser, nowSeconds } = require('./util');
const { mentionedJids, mentionsBot, namesForTags, tagsForNames } = require('./mentions');

// The real message content, looking through wrappers (disappearing, view once...).
function unwrap(message) {
  let content = message;

  for (let i = 0; i < 5; i++) {
    const inner =
      content?.ephemeralMessage?.message ||
      content?.viewOnceMessage?.message ||
      content?.viewOnceMessageV2?.message ||
      content?.documentWithCaptionMessage?.message;
    if (!inner) break;
    content = inner;
  }
  return content;
}

// Plain text (or media caption) of a WhatsApp message.
function extractText(message) {
  const content = unwrap(message);

  return (
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption ||
    content?.videoMessage?.caption ||
    ''
  );
}

// If this message is a reply (quote) to another message: its id, author and text.
function quotedInfo(message) {
  const content = unwrap(message);
  const context =
    content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.videoMessage?.contextInfo;

  if (!context?.stanzaId) return null;

  return {
    id: context.stanzaId,
    author: context.participant || '',
    text: extractText(context.quotedMessage).trim().slice(0, 500)
  };
}

// True if the quoted message was written by the bot: either it is stored as a
// bot reply, or its author is the bot's own phone number / LID.
function isReplyToBot(sock, chatId, quoted) {
  if (!quoted) return false;
  if (q.isBotMessage.get(chatId, quoted.id)) return true;

  const author = jidUser(quoted.author);
  if (!author) return false;
  return author === BOT_PHONE ||
    author === jidUser(sock.user?.id) ||
    author === jidUser(sock.user?.lid);
}

function isSupportedChat(chatId) {
  return (
    chatId.endsWith('@g.us') ||
    chatId.endsWith('@s.whatsapp.net') ||
    chatId.endsWith('@lid')
  );
}

// Owner-only "$ command". Never stored, never sent to OpenAI.
// Returns true when the message was a command attempt (handled or rejected).
function tryHandleCommand(sock, message, text, isGroup) {
  if (!text.startsWith(COMMAND_PREFIX) || message.key.fromMe) return false;
  if (!COMMANDS_ENABLED) return true;

  if (isOwner(message.key)) {
    handleCommand(sock, message, text).catch(error => {
      console.error('Command handling failed:', error.message);
    });
  } else if (!isGroup) {
    console.log(`Command rejected from ${message.key.remoteJid}`);
  }
  return true;
}

// Should the bot answer this message?
function shouldAnswer({ isGroup, text, key, chatId, repliesToBot, tagsBot }) {
  if (isGroup) return text.includes(TRIGGER) || repliesToBot || tagsBot;

  if (isAllowedDirect(key)) return true;

  console.log(`Direct chat ignored: ${chatId} alt=${key.remoteJidAlt || '-'}`);
  return false;
}

async function processMessage(sock, message) {
  if (!message?.message || !message.key?.remoteJid) return;

  const chatId = message.key.remoteJid;
  if (chatId === 'status@broadcast' || !isSupportedChat(chatId)) return;

  const isGroup = chatId.endsWith('@g.us');
  const rawText = extractText(message.message).trim();
  if (!rawText) return;

  if (tryHandleCommand(sock, message, rawText, isGroup)) return;

  // Tags arrive as "@<digits>": show them as names, and notice tags of the bot.
  const mentioned = mentionedJids(unwrap(message.message));
  const text = namesForTags(sock, chatId, rawText, mentioned);
  const tagsBot = mentionsBot(sock, mentioned);

  // Store every ordinary text message.
  const fromMe = Boolean(message.key.fromMe);
  const senderId = fromMe ? 'me' : (message.key.participant || chatId);
  const senderName = fromMe ? 'Bot/account owner' : message.pushName || senderId;
  const timestamp = Number(message.messageTimestamp) || nowSeconds();

  const stored = storeMessage(
    chatId,
    message.key.id,
    timestamp,
    senderName,
    senderId,
    text.slice(0, MAX_MESSAGE_CHARACTERS)
  );

  if (stored.changes === 0) return;   // duplicate delivery
  if (fromMe) return;                 // never answer our own account

  const quoted = quotedInfo(message.message);
  const repliesToBot = isReplyToBot(sock, chatId, quoted);

  if (!shouldAnswer({ isGroup, text, key: message.key, chatId, repliesToBot, tagsBot })) return;

  const prompt = buildReplyPrompt({
    isGroup,
    chat: chatId,
    senderId,
    senderName,
    text,
    messageId: message.key.id,
    quotedId: quoted?.id || '',
    quotedText: quoted?.text || '',
    quotedIsBot: repliesToBot,
    // Replying to the bot without its name: the model may decide to stay silent.
    optional: isGroup && repliesToBot && !tagsBot && !text.includes(TRIGGER)
  });

  console.log(`Processing request from ${chatId}`);

  const reply = await askAI(chatId, senderId, prompt, chatId);

  if (reply.includes(SKIP_TOKEN)) {
    console.log(`No reply needed in ${chatId}`);
    return;
  }

  // "@Name" in the reply becomes a real tag that notifies the person.
  const tagged = tagsForNames(chatId, reply);
  const sent = await sock.sendMessage(
    chatId,
    tagged.mentions.length ? { text: tagged.text, mentions: tagged.mentions } : { text: reply },
    isGroup ? { quoted: message } : undefined
  );

  // Keep the bot's own answer in the history.
  if (sent?.key?.id) {
    storeMessage(
      chatId,
      sent.key.id,
      nowSeconds(),
      'סרגיי (bot)',
      'bot',
      reply.slice(0, MAX_MESSAGE_CHARACTERS)
    );
  }

  console.log(`Reply sent to ${chatId}`);
}

module.exports = { processMessage, extractText, quotedInfo, isReplyToBot };
