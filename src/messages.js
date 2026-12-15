const { q } = require('./db');
const {
  TRIGGER, COMMAND_PREFIX, COMMANDS_ENABLED, MAX_MESSAGE_CHARACTERS
} = require('./config');
const { isOwner, isAllowedDirect } = require('./access');
const { handleCommand } = require('./commands');
const { askAI, buildReplyPrompt } = require('./ai');
const { nowSeconds } = require('./util');

// Plain text (or media caption) of a WhatsApp message, looking through wrappers.
function extractText(message) {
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

  return (
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption ||
    content?.videoMessage?.caption ||
    ''
  );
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
function shouldAnswer({ isGroup, text, key, chatId }) {
  if (isGroup) return text.includes(TRIGGER);

  if (isAllowedDirect(key)) return true;

  console.log(`Direct chat ignored: ${chatId} alt=${key.remoteJidAlt || '-'}`);
  return false;
}

async function processMessage(sock, message) {
  if (!message?.message || !message.key?.remoteJid) return;

  const chatId = message.key.remoteJid;
  if (chatId === 'status@broadcast' || !isSupportedChat(chatId)) return;

  const isGroup = chatId.endsWith('@g.us');
  const text = extractText(message.message).trim();
  if (!text) return;

  if (tryHandleCommand(sock, message, text, isGroup)) return;

  // Store every ordinary text message.
  const fromMe = Boolean(message.key.fromMe);
  const senderId = fromMe ? 'me' : (message.key.participant || chatId);
  const senderName = fromMe ? 'Bot/account owner' : message.pushName || senderId;
  const timestamp = Number(message.messageTimestamp) || nowSeconds();

  const stored = q.insertMessage.run(
    chatId,
    message.key.id,
    timestamp,
    senderName,
    senderId,
    text.slice(0, MAX_MESSAGE_CHARACTERS)
  );

  if (stored.changes === 0) return;   // duplicate delivery
  if (fromMe) return;                 // never answer our own account

  if (!shouldAnswer({ isGroup, text, key: message.key, chatId })) return;

  const prompt = buildReplyPrompt({
    isGroup,
    chat: chatId,
    senderId,
    senderName,
    text,
    messageId: message.key.id
  });

  console.log(`Processing request from ${chatId}`);

  const reply = await askAI(chatId, senderId, prompt, chatId);

  const sent = await sock.sendMessage(
    chatId,
    { text: reply },
    isGroup ? { quoted: message } : undefined
  );

  // Keep the bot's own answer in the history.
  if (sent?.key?.id) {
    q.insertMessage.run(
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

module.exports = { processMessage, extractText };
