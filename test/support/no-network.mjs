// Preloaded into child processes started by the offline tests. Any attempt to
// reach the network is refused and leaves a mark the test can look for.
globalThis.fetch = () => {
  process.stderr.write("NETWORK ATTEMPT\n");
  return Promise.reject(new Error("Network access is disabled in offline tests"));
};
