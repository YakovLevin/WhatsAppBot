// Shared runtime state (kept tiny on purpose).
module.exports = {
  sock: null,            // current WhatsApp socket
  stopping: false,       // true once shutdown has started
  reconnectTimer: null
};
