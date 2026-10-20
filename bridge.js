const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require('@whiskeysockets/baileys');

const pino = require('pino');
const fs = require('node:fs');
const path = require('node:path');

// Suppress libsignal session dumps that can contain private key material.
for (const method of ['log', 'info', 'warn']) {
  const original = console[method].bind(console);

  console[method] = (...args) => {
    if (
      typeof args[0] === 'string' &&
      /closing session|closing open session|decrypted message with closed session/i
        .test(args[0])
    ) {
      return;
    }

    original(...args);
  };
}

const PHONE = '972500000000';
const N8N = 'http://localhost:5678/webhook/whatsup';
const TRIGGER = 'סרגיי';

const HISTORY_LIMIT = 100;
const MAX_MESSAGE_CHARACTERS = 4000;

const AUTH_DIR = path.join(__dirname, 'auth_info');
const HISTORY_DIR = path.join(__dirname, 'history');

fs.mkdirSync(HISTORY_DIR, { recursive: true });

let stopping = false;
let reconnectTimer;
let messageQueue = Promise.resolve();

function historyFile(chatId) {
  const filename = Buffer.from(chatId).toString('hex');
  return path.join(HISTORY_DIR, `${filename}.json`);
}

function loadHistory(chatId) {
  const filename = historyFile(chatId);

  if (!fs.existsSync(filename)) return [];

  const history = JSON.parse(fs.readFileSync(filename, 'utf8'));

  if (!Array.isArray(history)) {
    throw new Error(`Invalid history file: ${filename}`);
  }

  return history;
}

function saveHistory(chatId, history) {
  const filename = historyFile(chatId);
  const temporary = `${filename}.tmp`;

  fs.writeFileSync(
    temporary,
    JSON.stringify(history.slice(-HISTORY_LIMIT), null, 2),
    { mode: 0o600 }
  );

  fs.renameSync(temporary, filename);
}

function extractText(message) {
  let content = message;

  // Handle common wrapped-message formats.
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

async function processMessage(sock, message) {
  if (!message?.message || !message.key?.remoteJid) return;

  const chatId = message.key.remoteJid;

  if (chatId === 'status@broadcast') return;

  // Collect only regular direct chats and groups.
  if (
    !chatId.endsWith('@g.us') &&
    !chatId.endsWith('@s.whatsapp.net') &&
    !chatId.endsWith('@lid')
  ) {
    return;
  }

  const text = extractText(message.message).trim();

  if (!text) return;

  let history = loadHistory(chatId);

  // Avoid saving or answering duplicate deliveries.
  if (history.some(entry => entry.id === message.key.id)) return;

  const timestamp =
    Number(message.messageTimestamp) ||
    Math.floor(Date.now() / 1000);

  const senderId =
    message.key.participant || chatId;

  const sender = message.key.fromMe
    ? 'Bot/account owner'
    : message.pushName || senderId;

  const previousHistory = history.slice();

  history.push({
    id: message.key.id,
    time: timestamp,
    sender,
    senderId,
    text: text.slice(0, MAX_MESSAGE_CHARACTERS)
  });

  saveHistory(chatId, history);

  // Save ordinary messages without calling OpenAI.
  if (message.key.fromMe || !text.includes(TRIGGER)) return;

  const context = previousHistory
    .slice(-(HISTORY_LIMIT - 1))
    .map(entry =>
      `[${new Date(entry.time * 1000).toISOString()}] ` +
      `${entry.sender}: ${entry.text}`
    )
    .join('\n');

  const prompt = [
    'Recent messages from this chat:',
    context || '(No earlier messages collected.)',
    '',
    'Current question:',
    text
  ].join('\n');

  console.log(`Processing request from ${chatId}`);

  const response = await fetch(N8N, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      groupId: chatId,
      sender: senderId,
      text: prompt
    })
  });

  if (!response.ok) {
    throw new Error(`n8n returned HTTP ${response.status}`);
  }

  const { reply } = await response.json();

  if (typeof reply !== 'string' || !reply.trim()) {
    throw new Error('n8n returned an empty or invalid reply');
  }

  const sent = await sock.sendMessage(
    chatId,
    { text: reply },
    { quoted: message }
  );

  // Keep the bot's response in local history too.
  history = loadHistory(chatId);

  if (sent?.key?.id && !history.some(entry => entry.id === sent.key.id)) {
    history.push({
      id: sent.key.id,
      time: Math.floor(Date.now() / 1000),
      sender: 'סרגיי (bot)',
      senderId: 'bot',
      text: reply.slice(0, MAX_MESSAGE_CHARACTERS)
    });

    saveHistory(chatId, history);
  }

  console.log(`Reply sent to ${chatId}`);
}

async function start() {
  if (stopping) return;

  const { state, saveCreds } =
    await useMultiFileAuthState(AUTH_DIR);

  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' })
  });

  let pairingRequested = false;
  let closed = false;

  sock.ev.on('creds.update', () => {
    saveCreds().catch(error => {
      console.error('Saving credentials failed:', error.message);
    });
  });

  sock.ev.on('connection.update', async update => {
    const { connection, lastDisconnect, qr } = update;

    if (connection === 'open') {
      console.log('CONNECTED');
    }

    if (connection === 'close') {
      closed = true;

      const code =
        lastDisconnect?.error?.output?.statusCode;

      console.log('closed, code', code);

      if (stopping) return;

      if (code === DisconnectReason.loggedOut) {
        console.error(
          'Logged out. Stop the bridge and pair again.'
        );
        return;
      }

      if (code === 440) {
        console.error(
          'Connection replaced. Check for another bridge process. ' +
          'Not reconnecting automatically to avoid a conflict loop.'
        );
        return;
      }

      clearTimeout(reconnectTimer);

      reconnectTimer = setTimeout(() => {
        start().catch(error => {
          console.error('Reconnect failed:', error.message);
        });
      }, 3000);

      return;
    }

    // Request a pairing code once WhatsApp provides pairing readiness.
    if (qr && !state.creds.registered && !pairingRequested) {
      pairingRequested = true;

      try {
        await new Promise(resolve => setTimeout(resolve, 1000));

        if (!closed && !stopping) {
          const code = await sock.requestPairingCode(PHONE);
          console.log('PAIRING CODE:', code);
        }
      } catch (error) {
        console.error('Pairing failed:', error.message);
        pairingRequested = false;
      }
    }
  });

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    // Ignore historical sync batches.
    if (type !== 'notify') return;

    // Process sequentially so history updates do not overwrite each other.
    for (const message of messages) {
      messageQueue = messageQueue
        .then(() => processMessage(sock, message))
        .catch(error => {
          console.error('Message processing failed:', error.message);
        });
    }
  });
}

function shutdown() {
  stopping = true;
  clearTimeout(reconnectTimer);
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

start().catch(error => {
  console.error('Bridge startup failed:', error.message);
  process.exitCode = 1;
});
