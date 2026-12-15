import path from 'node:path';
import type { AuthEvent, AuthPrompt } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { TaktDb } from '../db/index.js';
import { EncryptedPiCredentialStore } from '../runner/pi-runner.js';

export interface PiProviderServiceOptions {
  db: TaktDb;
  sessionSecret: string;
  agentDir: string;
}

export function createPiModelRuntime(options: PiProviderServiceOptions): Promise<ModelRuntime> {
  return ModelRuntime.create({
    credentials: new EncryptedPiCredentialStore(options.db, options.sessionSecret),
    authPath: path.join(options.agentDir, 'auth.json'),
    allowModelNetwork: false,
  });
}

export interface PiLoginInteraction {
  signal: AbortSignal;
  prompt: (prompt: AuthPrompt) => Promise<string>;
  notify: (event: AuthEvent) => void;
}
