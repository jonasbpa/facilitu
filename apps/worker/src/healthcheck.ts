// Container healthcheck: `node dist/healthcheck.js` exits 0 while heartbeats are fresh.
// The heartbeat job runs every HEARTBEAT_INTERVAL_MS and the processor stamps HEARTBEAT_FILE, so a
// fresh file proves Redis answers, the scheduler fires and this worker consumes jobs. With more
// than one worker replica a heartbeat reaches only one of them; revisit this check then.
import { statSync } from 'node:fs';

import { parseEnv } from './config/env.js';
import { isHeartbeatFresh } from './system/heartbeat-health.js';

function check(): boolean {
  const env = parseEnv(process.env);
  try {
    const { mtimeMs } = statSync(env.HEARTBEAT_FILE);
    return isHeartbeatFresh(mtimeMs, Date.now(), env.HEARTBEAT_INTERVAL_MS);
  } catch {
    return false;
  }
}

process.exitCode = check() ? 0 : 1;
