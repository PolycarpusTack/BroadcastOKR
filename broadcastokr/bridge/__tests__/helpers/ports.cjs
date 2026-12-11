/**
 * A port the OS says is free, for a bridge a suite is about to spawn.
 *
 * The suites used to pick `5400 + random(90)` and the like. On this PC
 * PostgreSQL listens on 5432/5433/5437 and svchost on 5040, and two suites
 * shared each of the 5100 and 5200 ranges while node --test runs files in
 * parallel. A bridge that lost the race could not bind, and the health probe
 * then hung on Postgres (2026-12-11: "bridge did not start" after 79 s).
 *
 * Synchronous on purpose, so suites can keep `const PORT = freePort()` at the
 * top: a throwaway node process listens on port 0 and prints what it got.
 */
const { execFileSync } = require('node:child_process');

const PROBE = "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})";

function freePort() {
  const port = Number(execFileSync(process.execPath, ['-e', PROBE], { encoding: 'utf8', execArgv: [] }));
  if (!Number.isInteger(port) || port <= 0) throw new Error(`no free port from the probe: ${port}`);
  return port;
}

module.exports = { freePort };
