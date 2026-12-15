const { exec } = require('node:child_process');
const {
  COMMAND_PREFIX, COMMAND_TIMEOUT_MS, COMMAND_MAX_BUFFER,
  REPLY_CHUNK_SIZE, REPLY_MAX_CHUNKS
} = require('./config');
const { stripAnsi } = require('./util');

function runShell(command) {
  return new Promise(resolve => {
    exec(
      command,
      {
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_MAX_BUFFER,
        killSignal: 'SIGKILL',
        cwd: process.env.HOME || __dirname,
        env: { ...process.env, TERM: 'dumb', NO_COLOR: '1' }
      },
      (error, stdout, stderr) => resolve({ error, stdout, stderr })
    );
  });
}

function buildOutput({ error, stdout, stderr }) {
  let output = stripAnsi(stdout || '');

  if (stderr) output += `${output ? '\n' : ''}[stderr]\n${stripAnsi(stderr)}`;

  if (error?.killed) {
    output += `\n[timed out after ${COMMAND_TIMEOUT_MS / 1000}s]`;
  } else if (error && typeof error.code === 'number') {
    output += `\n[exit code ${error.code}]`;
  } else if (error && !output.trim()) {
    output = `error: ${error.message}`;
  }

  return output.trim() ? output : '(no output)';
}

function splitIntoChunks(output) {
  const chunks = [];
  for (let i = 0; i < output.length; i += REPLY_CHUNK_SIZE) {
    chunks.push(output.slice(i, i + REPLY_CHUNK_SIZE));
  }

  const shown = chunks.slice(0, REPLY_MAX_CHUNKS);
  if (chunks.length > REPLY_MAX_CHUNKS) {
    shown[shown.length - 1] += '\n[output truncated]';
  }
  return shown;
}

// Runs "$ <command>" from the owner and sends the output back as monospace text.
async function handleCommand(sock, message, text) {
  const chatId = message.key.remoteJid;
  const command = text.slice(COMMAND_PREFIX.length).trim();
  if (!command) return;

  const result = await runShell(command);

  for (const chunk of splitIntoChunks(buildOutput(result))) {
    await sock.sendMessage(chatId, { text: '```' + chunk + '```' });
  }
}

module.exports = { handleCommand };
