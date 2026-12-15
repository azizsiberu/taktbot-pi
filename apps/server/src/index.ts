import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { createDatabase } from './db/index.js';
import { seedDefaultData } from './db/seed.js';
import { createTaktApp } from './app.js';

const config = loadConfig();
const { db, sqlite } = createDatabase(config.dbPath);
seedDefaultData(db, config.botsDir, {
  port: config.port,
  internalToken: config.internalToken,
});

const { app, runner, shutdown } = createTaktApp({ config, db });
const agyStatus = config.agentRuntime === 'agy' ? runner.detectStatus(true) : null;

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    console.log(
      `[takt] server listening on http://${info.address}:${info.port} (runtime=${config.agentRuntime}${
        agyStatus ? `, agy=${agyStatus.effectiveMode}, target=${agyStatus.targetLabel}${agyStatus.version ? `, version=${agyStatus.version}` : ''}` : ''
      })`
    );
  }
);

let stopping = false;
const shutdownServer = async () => {
  if (stopping) return;
  stopping = true;
  server.close();
  try {
    await shutdown();
  } finally {
    sqlite.close();
  }
};

process.once('SIGINT', () => void shutdownServer());
process.once('SIGTERM', () => void shutdownServer());
