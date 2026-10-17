for (const k of ['info', 'warn']) { const o = console[k]; console[k] = (...a) => { if (typeof a[0] === 'string' && /session|prekey/i.test(a[0])) return; o(...a); }; }
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');

const PHONE = '972500000000';
const N8N = 'http://localhost:5678/webhook/whatsup';

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }) });

  let asked = false;
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;
    if (!asked && !sock.authState.creds.registered && (qr || connection === 'connecting')) {
      asked = true;
      await new Promise(r => setTimeout(r, 2000));
      try { console.log('PAIRING CODE:', await sock.requestPairingCode(PHONE)); }
      catch (e) { console.log('pairing failed:', e.message); asked = false; }
    }
    if (connection === 'open') console.log('CONNECTED');
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('closed, code', code);
      if (code !== DisconnectReason.loggedOut) setTimeout(start, 2000);
      else console.log('Logged out. Delete auth_info and pair again.');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const m = messages[0];
    if (!m.message || m.key.fromMe) return;
    const text = m.message.conversation || m.message.extendedTextMessage?.text || '';
    if (!text.includes('!ask')) return;
    try {
      const r = await fetch(N8N, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupId: m.key.remoteJid, sender: m.key.participant, text })
      });
      const { reply } = await r.json();
      if (reply) await sock.sendMessage(m.key.remoteJid, { text: reply }, { quoted: m });
    } catch (e) { console.error('error:', e.message); }
  });
}

process.on('unhandledRejection', e => console.error('unhandled:', e?.message || e));
start();
