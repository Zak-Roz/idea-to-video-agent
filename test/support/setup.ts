/**
 * Runs before every test file. Offline tests must never reach a paid API:
 * the key is removed and the network is closed.
 */
delete process.env.OPENROUTER_API_KEY;

const blocked: typeof fetch = () =>
  Promise.reject(new Error("Network access is disabled in offline tests"));
globalThis.fetch = blocked;
