// Entry point: wires the modules together. Logic lives in ./src.
require('./src/logging');

const state = require('./src/state');
const { closeDb } = require('./src/db');
const { startApi, stopApi } = require('./src/search');
const { startDailyJob } = require('./src/summary');
const { start } = require('./src/whatsapp');

function shutdown() {
  state.stopping = true;
  clearTimeout(state.reconnectTimer);
  stopApi();
  closeDb();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', error => {
  console.error('Unhandled rejection:', error?.message || error);
});

startApi();
startDailyJob();

start().catch(error => {
  console.error('Bridge startup failed:', error.message);
  process.exitCode = 1;
});
