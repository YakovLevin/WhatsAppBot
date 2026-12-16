const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestWaWebVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const { AUTH_DIR, BOT_PHONE, COMMANDS_ENABLED } = require('./config');
const state = require('./state');
const { processMessage } = require('./messages');

// Messages are handled one at a time so database writes never interleave.
let messageQueue = Promise.resolve();

function enqueue(sock, message) {
  messageQueue = messageQueue
    .then(() => processMessage(sock, message))
    .catch(error => {
      console.error('Message processing failed:', error.message);
    });
}

function scheduleReconnect() {
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = setTimeout(() => {
    start().catch(error => console.error('Reconnect failed:', error.message));
  }, 3000);
}

function handleClose(lastDisconnect) {
  const code = lastDisconnect?.error?.output?.statusCode;
  console.log('closed, code', code);

  if (state.stopping) return;

  if (code === DisconnectReason.loggedOut) {
    console.error('Logged out. Stop the bridge and pair again.');
    return;
  }

  if (code === 440) {
    console.error(
      'Connection replaced. Check for another bridge process. ' +
      'Not reconnecting automatically to avoid a conflict loop.'
    );
    return;
  }

  scheduleReconnect();
}

async function start() {
  if (state.stopping) return;

  const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  // WhatsApp rejects outdated client versions (code 405), so ask for the current one.
  const { version, isLatest, error } = await fetchLatestWaWebVersion({});
  if (!isLatest) console.warn('Could not fetch WA Web version, using bundled one:', error?.message || error);

  const sock = makeWASocket({
    version,
    auth: authState,
    logger: pino({ level: 'silent' })
  });

  state.sock = sock;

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
      if (!COMMANDS_ENABLED) console.warn('Terminal commands disabled: set OWNER_PHONE.');
    }

    if (connection === 'close') {
      closed = true;
      handleClose(lastDisconnect);
      return;
    }

    // First-time link: request a pairing code once WhatsApp is ready.
    // PAIR_WITH_QR=1: write each QR string to a file instead of using a pairing code.
    if (qr && process.env.PAIR_WITH_QR) {
      require('node:fs').writeFileSync(require('node:path').join(AUTH_DIR, '..', 'pairing-qr.txt'), qr);
      console.log('QR updated');
      return;
    }

    if (qr && !authState.creds.registered && !pairingRequested && !BOT_PHONE) {
      console.error('BOT_PHONE not set: cannot request a pairing code (set it in ecosystem.config.js).');
      pairingRequested = true;
    }

    if (qr && !authState.creds.registered && !pairingRequested) {
      pairingRequested = true;
      try {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (!closed && !state.stopping) {
          console.log('PAIRING CODE:', await sock.requestPairingCode(BOT_PHONE));
        }
      } catch (error) {
        console.error('Pairing failed:', error.message);
        pairingRequested = false;
      }
    }
  });

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    if (type !== 'notify') return;   // ignore history sync batches
    for (const message of messages) enqueue(sock, message);
  });
}

module.exports = { start };
