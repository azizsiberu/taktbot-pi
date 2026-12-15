import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgyConnectionSettings,
  AgyRequestedMode,
  AgyTransportMode,
} from '@takt/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

export type { AgyRequestedMode, AgyTransportMode };

export interface ServerConfig {
  port: number;
  host: string;
  nodeEnv: string;
  dataDir: string;
  dbPath: string;
  botsDir: string;
  agyBin: string;
  agyMode: AgyRequestedMode;
  agyConnection?: AgyConnectionSettings;
  agentRuntime?: 'agy' | 'pi';
  printTimeout: string;
  authPassword: string;
  authToken: string;
  disableAuth: boolean;
  sessionSecret: string;
  internalToken: string;
  webDistDir: string;
}

function parseAgyMode(value: string | undefined, nodeEnv: string): AgyRequestedMode {
  if (value === 'cli' || value === 'auto' || value === 'mock') {
    return value;
  }
  return nodeEnv === 'production' ? 'cli' : 'auto';
}

function parseTransportMode(value: string | undefined, sshHost: string): AgyTransportMode {
  if (value === 'ssh') return 'ssh';
  if (value === 'local') return 'local';
  return sshHost.trim() ? 'ssh' : 'local';
}

export function loadConfig(): ServerConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const dataDir = path.resolve(repoRoot, process.env.TAKT_DATA_DIR ?? './data');
  const botsDir = path.resolve(repoRoot, process.env.TAKT_BOTS_DIR ?? './bots');
  const webDistDir = path.resolve(repoRoot, process.env.TAKT_WEB_DIST ?? './apps/web/dist');
  const agyBin = process.env.TAKT_AGY_BIN ?? 'agy';
  const agyMode = parseAgyMode(process.env.TAKT_AGY_MODE, nodeEnv);
  const sshHost = (process.env.TAKT_SSH_HOST ?? '').trim();
  const sshPortRaw = Number(process.env.TAKT_SSH_PORT ?? 22);
  const sshPort =
    Number.isInteger(sshPortRaw) && sshPortRaw >= 1 && sshPortRaw <= 65535 ? sshPortRaw : 22;

  const agyConnection: AgyConnectionSettings = {
    transport: parseTransportMode(process.env.TAKT_AGY_TRANSPORT, sshHost),
    requestedMode: agyMode,
    localAgyBin: agyBin,
    ssh: {
      host: sshHost,
      port: sshPort,
      username: (process.env.TAKT_SSH_USER ?? '').trim(),
      identityFile: (process.env.TAKT_SSH_KEY ?? '').trim(),
      remoteAgyBin: (process.env.TAKT_SSH_AGY_BIN ?? 'agy').trim() || 'agy',
      remoteBotsDir: (process.env.TAKT_SSH_BOTS_DIR ?? '~/takt-bots').trim(),
    },
  };

  return {
    port: Number(process.env.PORT ?? 3001),
    host: process.env.HOST ?? '0.0.0.0',
    nodeEnv,
    dataDir,
    dbPath: path.join(dataDir, 'takt.db'),
    botsDir,
    agyBin,
    agyMode,
    agyConnection,
    agentRuntime: process.env.TAKT_AGENT_RUNTIME === 'pi' ? 'pi' : 'agy',
    printTimeout: process.env.TAKT_PRINT_TIMEOUT ?? '900s',
    authPassword: process.env.TAKT_AUTH_PASSWORD ?? '',
    authToken: process.env.TAKT_AUTH_TOKEN ?? '',
    disableAuth: process.env.TAKT_DISABLE_AUTH === 'true',
    sessionSecret: process.env.TAKT_SESSION_SECRET ?? '',
    internalToken:
      process.env.TAKT_INTERNAL_TOKEN ?? crypto.randomBytes(24).toString('hex'),
    webDistDir,
  };
}
