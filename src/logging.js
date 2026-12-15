// Hide libsignal session dumps that can contain private key material.
const NOISY = /closing session|closing open session|decrypted message with closed session/i;

for (const method of ['log', 'info', 'warn']) {
  const original = console[method].bind(console);

  console[method] = (...args) => {
    if (typeof args[0] === 'string' && NOISY.test(args[0])) return;
    original(...args);
  };
}
