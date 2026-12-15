import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ActiveRunInfo,
  AgyConnectionSettings,
  AgyConnectionStatus,
  AgyRequestedMode,
  AgySshConfig,
  Bot,
  MessageSegment,
  TaktSseEvent,
  TokenUsage,
  ToolTraceItem,
} from '@takt/shared';
import { parseAgyStreamLine, upsertToolTrace } from './agy-parser.js';
import type { RunExecutionParams, RunExecutionResult } from './runner.js';
import { getPluginRuntimeEnv } from '../services/plugin-connections.js';
import type { TaktDb } from '../db/index.js';
import { parseAgyCreditsOutput, parseAgyQuotaOutput } from './account-usage.js';
export type { RunExecutionParams, RunExecutionResult } from './runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_AGY_SCRIPT = path.resolve(__dirname, 'mock-agy.mjs');

export type AgyBinaryStatus = AgyConnectionStatus;

export function quotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function quotePosixPath(p: string): string {
  const trimmed = p.trim();
  if (trimmed === '~') return '"$HOME"';
  if (trimmed.startsWith('~/')) {
    return `"$HOME/"${quotePosix(trimmed.slice(2))}`;
  }
  return quotePosix(trimmed);
}

export function computeRemoteBotDir(remoteBotsDir: string, botHandle: string): string | null {
  const base = remoteBotsDir.trim().replace(/\/+$/, '');
  if (!base) return null;
  const slug = botHandle
    .replace(/^@/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-');
  if (!slug) return base;
  return `${base}/${slug}`;
}

export function formatTargetLabel(settings: AgyConnectionSettings): string {
  if (settings.transport === 'ssh') {
    const host = settings.ssh.host.trim();
    if (!host) return 'SSH (belum diatur)';
    const userPart = settings.ssh.username.trim() ? `${settings.ssh.username.trim()}@` : '';
    const portPart = settings.ssh.port && settings.ssh.port !== 22 ? `:${settings.ssh.port}` : '';
    return `SSH (${userPart}${host}${portPart})`;
  }
  return `Local (${settings.localAgyBin || 'agy'})`;
}

export function buildSshExecSpec(
  ssh: AgySshConfig,
  agyArgs: string[],
  remoteCwd?: string | null,
  extraEnv?: Record<string, string>
): { command: string; args: string[] } {
  const sshArgs: string[] = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'StrictHostKeyChecking=accept-new',
  ];

  if (ssh.port && ssh.port !== 22) {
    sshArgs.push('-p', String(ssh.port));
  }
  if (ssh.identityFile.trim()) {
    sshArgs.push('-i', ssh.identityFile.trim());
  }

  const target = ssh.username.trim()
    ? `${ssh.username.trim()}@${ssh.host.trim()}`
    : ssh.host.trim();
  sshArgs.push(target);

  const remoteBin = ssh.remoteAgyBin.trim() || 'agy';
  const agyCmd = [quotePosixPath(remoteBin), ...agyArgs.map(quotePosix)].join(' ');
  const envExports: string[] = [];
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        envExports.push(`export ${k}=${quotePosix(v)};`);
      }
    }
  }
  const envPrefix = envExports.length > 0 ? `${envExports.join(' ')} ` : '';
  const pathPrefix = `export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"; ${envPrefix}`;
  const remoteCmd = remoteCwd
    ? `${pathPrefix}mkdir -p ${quotePosixPath(remoteCwd)} && cd ${quotePosixPath(remoteCwd)} && ${agyCmd}`
    : `${pathPrefix}${agyCmd}`;

  sshArgs.push(remoteCmd);
  return { command: 'ssh', args: sshArgs };
}


interface ActiveRunEntry {
  info: ActiveRunInfo;
  child: ChildProcess;
  canceled: boolean;
}

export function buildAgyArgs(opts: {
  prompt: string;
  conversationId: string | null;
  bot: Bot;
  printTimeout: string;
}): string[] {
  const args: string[] = ['-p', opts.prompt, '--output-format', 'stream-json'];

  if (opts.conversationId) {
    args.push('--conversation', opts.conversationId);
  }
  if (opts.bot.agentName && opts.bot.agentName.trim()) {
    args.push('--agent', opts.bot.agentName.trim());
  }
  if (opts.bot.model && opts.bot.model.trim()) {
    args.push('--model', opts.bot.model.trim());
  }
  if (opts.printTimeout && opts.printTimeout !== '0s') {
    args.push('--print-timeout', opts.printTimeout);
  }

  // Map Takt permission policies onto official `agy` CLI flags
  switch (opts.bot.permissionMode) {
    case 'read-only':
      args.push('--mode', 'plan');
      break;
    case 'workspace':
      args.push(
        '--mode',
        'accept-edits',
        '--settings',
        JSON.stringify({ toolPermission: 'always-proceed', allowNonWorkspaceAccess: false })
      );
      break;
    case 'sandbox':
      args.push('--sandbox');
      break;
    case 'full':
      args.push('--dangerously-skip-permissions');
      break;
  }

  return args;
}

export class AgyRunner {
  private settings: AgyConnectionSettings;
  private resolvedAgyBin: string;
  private activeRuns = new Map<string, ActiveRunEntry>();
  private cachedStatus: AgyBinaryStatus | null = null;

  constructor(opts: {
    agyBin?: string;
    requestedMode?: AgyRequestedMode;
    connection?: AgyConnectionSettings;
  }) {
    if (opts.connection) {
      this.settings = {
        ...opts.connection,
        ssh: { ...opts.connection.ssh },
      };
    } else {
      const localBin = opts.agyBin ?? 'agy';
      this.settings = {
        transport: 'local',
        requestedMode: opts.requestedMode ?? 'auto',
        localAgyBin: localBin,
        ssh: {
          host: '',
          port: 22,
          username: '',
          identityFile: '',
          remoteAgyBin: 'agy',
          remoteBotsDir: '~/takt-bots',
        },
      };
    }
    this.resolvedAgyBin = this.settings.localAgyBin;
  }

  getSettings(): AgyConnectionSettings {
    return {
      ...this.settings,
      ssh: { ...this.settings.ssh },
    };
  }

  updateSettings(next: AgyConnectionSettings): void {
    this.settings = {
      ...next,
      ssh: { ...next.ssh },
    };
    this.resolvedAgyBin = next.localAgyBin || 'agy';
    this.cachedStatus = null;
  }

  private getCandidateBinaries(localAgyBin: string): string[] {
    const candidates = [localAgyBin];
    if (localAgyBin === 'agy' || localAgyBin === 'agy.exe') {
      if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
        candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
      } else {
        candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy'));
        candidates.push('/usr/local/bin/agy');
      }
    }
    return Array.from(new Set(candidates));
  }

  private buildStatusFromProbe(
    settings: AgyConnectionSettings,
    probeResult: { available: boolean; version: string | null; error: string | null }
  ): AgyConnectionStatus {
    const effectiveMode: 'cli' | 'mock' =
      settings.requestedMode === 'mock'
        ? 'mock'
        : settings.requestedMode === 'cli'
          ? 'cli'
          : probeResult.available
            ? 'cli'
            : 'mock';

    return {
      transport: settings.transport,
      effectiveMode,
      requestedMode: settings.requestedMode,
      available: probeResult.available,
      version: probeResult.version,
      targetLabel: formatTargetLabel(settings),
      error: probeResult.error,
    };
  }

  getRuntimeStatus(): { available: boolean; version: string | null } {
    const status = this.detectStatus();
    return { available: status.available, version: status.version };
  }

  detectStatus(force = false): AgyBinaryStatus {
    if (this.cachedStatus && !force) {
      return this.cachedStatus;
    }

    const settings = this.settings;
    let available = false;
    let version: string | null = null;
    let error: string | null = null;

    if (settings.requestedMode !== 'mock') {
      if (settings.transport === 'ssh') {
        if (!settings.ssh.host.trim()) {
          error = 'Host SSH belum diisi';
        } else {
          try {
            const spec = buildSshExecSpec(settings.ssh, ['--version'], null);
            const probe = spawnSync(spec.command, spec.args, {
              encoding: 'utf8',
              timeout: 5000,
              shell: false,
            });
            if (!probe.error && probe.status === 0) {
              available = true;
              version = (probe.stdout || probe.stderr || '').trim().split('\n')[0] || 'installed';
            } else {
              error =
                probe.error?.message ||
                (probe.stderr || probe.stdout || '').trim().split('\n')[0] ||
                `SSH exit code ${probe.status ?? 'unknown'}`;
            }
          } catch (err) {
            error = err instanceof Error ? err.message : 'Gagal menjalankan SSH';
          }
        }
      } else {
        for (const candidate of this.getCandidateBinaries(settings.localAgyBin)) {
          try {
            if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) {
              continue;
            }
            const probe = spawnSync(candidate, ['--version'], {
              encoding: 'utf8',
              timeout: 3000,
              shell: false,
            });
            if (!probe.error && probe.status === 0) {
              available = true;
              this.resolvedAgyBin = candidate;
              version = (probe.stdout || probe.stderr || '').trim().split('\n')[0] || 'installed';
              break;
            }
          } catch {
            // try next candidate
          }
        }
        if (!available) {
          error = `Binary "${settings.localAgyBin}" tidak ditemukan di komputer ini`;
        }
      }
    }

    this.cachedStatus = this.buildStatusFromProbe(settings, { available, version, error });
    return this.cachedStatus;
  }

  async probeConnection(candidateSettings?: AgyConnectionSettings): Promise<AgyConnectionStatus> {
    const settings = candidateSettings ?? this.settings;
    const isCurrent = !candidateSettings;

    if (settings.requestedMode === 'mock') {
      const status = this.buildStatusFromProbe(settings, {
        available: false,
        version: null,
        error: null,
      });
      if (isCurrent) this.cachedStatus = status;
      return status;
    }

    const runProbe = (command: string, args: string[], timeoutMs: number) =>
      new Promise<{ ok: boolean; stdout: string; stderr: string; error: string | null }>(
        (resolve) => {
          let stdout = '';
          let stderr = '';
          let done = false;

          let child: ChildProcess;
          try {
            child = spawn(command, args, {
              shell: false,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: process.env,
            });
          } catch (err) {
            resolve({
              ok: false,
              stdout: '',
              stderr: '',
              error: err instanceof Error ? err.message : String(err),
            });
            return;
          }

          const timer = setTimeout(() => {
            if (!done) {
              done = true;
              try {
                child.kill('SIGTERM');
              } catch {
                // ignore
              }
              resolve({ ok: false, stdout, stderr, error: 'Koneksi timeout' });
            }
          }, timeoutMs);

          child.stdout?.on('data', (c: Buffer) => {
            stdout += c.toString('utf8');
          });
          child.stderr?.on('data', (c: Buffer) => {
            stderr += c.toString('utf8');
          });
          child.on('error', (err) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({ ok: false, stdout, stderr, error: err.message });
          });
          child.on('close', (code) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({
              ok: code === 0,
              stdout,
              stderr,
              error:
                code === 0
                  ? null
                  : (stderr || stdout).trim().split('\n')[0] || `Exit code ${code ?? 'unknown'}`,
            });
          });
        }
      );

    if (settings.transport === 'ssh') {
      if (!settings.ssh.host.trim()) {
        const status = this.buildStatusFromProbe(settings, {
          available: false,
          version: null,
          error: 'Host / IP server remote belum diisi',
        });
        if (isCurrent) this.cachedStatus = status;
        return status;
      }
      const spec = buildSshExecSpec(settings.ssh, ['--version'], null);
      const res = await runProbe(spec.command, spec.args, 10_000);
      const version = res.ok
        ? (res.stdout || res.stderr).trim().split('\n')[0] || 'installed'
        : null;
      const status = this.buildStatusFromProbe(settings, {
        available: res.ok,
        version,
        error: res.ok ? null : res.error,
      });
      if (isCurrent) this.cachedStatus = status;
      return status;
    }

    for (const candidate of this.getCandidateBinaries(settings.localAgyBin)) {
      if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) {
        continue;
      }
      const res = await runProbe(candidate, ['--version'], 4_000);
      if (res.ok) {
        if (isCurrent) {
          this.resolvedAgyBin = candidate;
        }
        const version = (res.stdout || res.stderr).trim().split('\n')[0] || 'installed';
        const status = this.buildStatusFromProbe(settings, {
          available: true,
          version,
          error: null,
        });
        if (isCurrent) this.cachedStatus = status;
        return status;
      }
    }

    const status = this.buildStatusFromProbe(settings, {
      available: false,
      version: null,
      error: `Binary "${settings.localAgyBin}" tidak ditemukan di komputer ini`,
    });
    if (isCurrent) this.cachedStatus = status;
    return status;
  }

  buildCliSpawnSpec(
    agyArgs: string[],
    opts?: { cwd?: string; botHandle?: string; extraEnv?: Record<string, string> }
  ): { command: string; args: string[]; cwd?: string } {
    if (this.settings.transport === 'ssh') {
      const remoteCwd = opts?.botHandle
        ? computeRemoteBotDir(this.settings.ssh.remoteBotsDir, opts.botHandle)
        : null;
      const spec = buildSshExecSpec(this.settings.ssh, agyArgs, remoteCwd, opts?.extraEnv);
      return { command: spec.command, args: spec.args };
    }
    return {
      command: this.resolvedAgyBin,
      args: agyArgs,
      cwd: opts?.cwd,
    };
  }

  spawnAgyCommand(agyArgs: string[], opts?: { cwd?: string; botHandle?: string }): ChildProcess {
    this.detectStatus();
    const spec = this.buildCliSpawnSpec(agyArgs, opts);
    return spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
  }

  listActiveRuns(): ActiveRunInfo[] {
    return Array.from(this.activeRuns.values()).map((entry) => ({ ...entry.info }));
  }

  getPluginRuntimeEnv(db: TaktDb): Promise<Record<string, string>> {
    return getPluginRuntimeEnv(db, this);
  }

  async getAccountUsage(): Promise<{ quotas: import('@takt/shared').QuotaBucket[]; remainingCredits: number | null }> {
    const status = this.detectStatus();
    if (!status.available) return { quotas: [], remainingCredits: null };
    const runPrint = (prompt: string) => new Promise<string>((resolve) => {
      const child = this.spawnAgyCommand(['-p', prompt, '--print-timeout', '12s']);
      let stdout = '';
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
        resolve('');
      }, 12_000);
      child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
      child.on('error', () => { clearTimeout(timer); resolve(''); });
      child.on('close', (code) => { clearTimeout(timer); resolve(code === 0 ? stdout : ''); });
    });
    const [usageOut, creditsOut] = await Promise.all([runPrint('/usage'), runPrint('/credits')]);
    return { quotas: parseAgyQuotaOutput(usageOut), remainingCredits: parseAgyCreditsOutput(creditsOut) };
  }

  getResolvedBinary(): string {
    this.detectStatus();
    return this.settings.transport === 'ssh' ? this.settings.ssh.remoteAgyBin : this.resolvedAgyBin;
  }

  cancel(runId: string): boolean {
    const entry = this.activeRuns.get(runId);
    if (!entry) return false;

    entry.canceled = true;
    const child = entry.child;

    try {
      child.kill('SIGTERM');
    } catch {
      // process may already have exited
    }

    const forceTimer = setTimeout(() => {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }, 3000);
    forceTimer.unref?.();

    return true;
  }

  async run(params: RunExecutionParams): Promise<RunExecutionResult> {
    const status = this.detectStatus();
    const cliArgs = buildAgyArgs({
      prompt: params.prompt,
      conversationId: params.conversationId,
      bot: params.bot,
      printTimeout: params.printTimeout,
    });

    const cwd = params.bot.cwd;
    if (!fs.existsSync(cwd)) {
      fs.mkdirSync(cwd, { recursive: true });
    }

    let command: string;
    let spawnArgs: string[];
    let spawnCwd: string | undefined = cwd;

    if (status.effectiveMode === 'mock') {
      command = process.execPath;
      spawnArgs = [MOCK_AGY_SCRIPT, ...cliArgs];
    } else {
      const spec = this.buildCliSpawnSpec(cliArgs, {
        cwd,
        botHandle: params.bot.handle,
        extraEnv: params.extraEnv,
      });
      command = spec.command;
      spawnArgs = spec.args;
      spawnCwd = spec.cwd;
    }

    const startedAt = Date.now();
    const startedAtIso = new Date(startedAt).toISOString();
    const spawnEnv =
      this.settings.transport === 'local' && params.extraEnv && Object.keys(params.extraEnv).length > 0
        ? { ...process.env, ...params.extraEnv }
        : process.env;

    return new Promise<RunExecutionResult>((resolve) => {
      let child: ChildProcess;
      try {
        // Never use shell: true to prevent command injection
        child = spawn(command, spawnArgs, {
          cwd: spawnCwd,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: spawnEnv,
        });
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        params.onEvent({
          type: 'run.error',
          runId: params.runId,
          roomId: params.roomId,
          botId: params.bot.id,
          messageId: params.messageId,
          error: errorMsg,
          timestamp: new Date().toISOString(),
        });
        resolve({
          conversationId: params.conversationId,
          contentMd: '',
          thoughts: null,
          traces: [],
          segments: [],
          usage: null,
          durationSeconds: 0,
          status: 'error',
          errorMessage: errorMsg,
        });
        return;
      }

      const entry: ActiveRunEntry = {
        info: {
          runId: params.runId,
          roomId: params.roomId,
          botId: params.bot.id,
          messageId: params.messageId,
          pid: child.pid ?? null,
          status: 'running',
          startedAt: startedAtIso,
        },
        child,
        canceled: false,
      };
      this.activeRuns.set(params.runId, entry);

      let stdoutBuffer = '';
      let stderrBuffer = '';
      let conversationId: string | null = params.conversationId;
      let contentMd = '';
      let lastTextStepIndex: number | null = null;
      let thoughts = '';
      const traces: ToolTraceItem[] = [];
      const segments: MessageSegment[] = [];
      let usage: TokenUsage | null = null;
      let durationSeconds: number | null = null;
      let terminalStatus: 'done' | 'error' | 'canceled' | null = null;
      let terminalError: string | null = null;
      let emittedInit = false;

      const handleLine = (line: string) => {
        const action = parseAgyStreamLine(line);
        const nowIso = new Date().toISOString();

        switch (action.kind) {
          case 'init': {
            if (action.conversationId) {
              conversationId = action.conversationId;
            }
            emittedInit = true;
            params.onEvent({
              type: 'run.init',
              runId: params.runId,
              roomId: params.roomId,
              botId: params.bot.id,
              messageId: params.messageId,
              conversationId,
              pid: child.pid ?? null,
              model: action.model ?? params.bot.model ?? undefined,
              permissionMode: action.permissionMode,
              cwd: action.cwd ?? cwd,
              tools: action.tools,
              timestamp: nowIso,
            });
            break;
          }

          case 'thought_delta': {
            thoughts += action.delta;
            params.onEvent({
              type: 'thought.delta',
              runId: params.runId,
              roomId: params.roomId,
              messageId: params.messageId,
              delta: action.delta,
              timestamp: nowIso,
            });
            break;
          }

          case 'text_delta': {
            if (action.conversationId && !conversationId) {
              conversationId = action.conversationId;
            }
            if (
              lastTextStepIndex !== null &&
              lastTextStepIndex !== action.stepIndex &&
              contentMd.trim().length > 0 &&
              !contentMd.endsWith('\n\n')
            ) {
              contentMd += '\n\n';
            }
            lastTextStepIndex = action.stepIndex;
            contentMd += action.delta;

            const segId = `text_${action.stepIndex}`;
            const existingSeg = segments.find(
              (s): s is Extract<MessageSegment, { kind: 'text' }> =>
                s.kind === 'text' && s.id === segId
            );
            if (existingSeg) {
              existingSeg.contentMd += action.delta;
            } else {
              segments.push({
                id: segId,
                kind: 'text',
                stepIndex: action.stepIndex,
                contentMd: action.delta,
              });
            }

            params.onEvent({
              type: 'message.delta',
              runId: params.runId,
              roomId: params.roomId,
              messageId: params.messageId,
              stepIndex: action.stepIndex,
              delta: action.delta,
              timestamp: nowIso,
            });
            break;
          }

          case 'tool_update': {
            const { trace, isNew } = upsertToolTrace(traces, action, nowIso);
            const toolSegId = `tool_${trace.id}`;
            if (!segments.some((s) => s.id === toolSegId)) {
              segments.push({
                id: toolSegId,
                kind: 'tool',
                traceId: trace.id,
              });
            }
            params.onEvent({
              type: trace.state === 'running' && isNew ? 'tool.start' : trace.state === 'running' ? 'tool.start' : 'tool.end',
              runId: params.runId,
              roomId: params.roomId,
              messageId: params.messageId,
              trace,
              timestamp: nowIso,
            });
            break;
          }

          case 'result': {
            if (action.conversationId) {
              conversationId = action.conversationId;
            }
            if (action.usage) {
              usage = action.usage;
            }
            if (action.durationSeconds !== null) {
              durationSeconds = action.durationSeconds;
            }
            if (action.response && !contentMd) {
              contentMd = action.response;
              if (!segments.some((s) => s.kind === 'text')) {
                segments.push({
                  id: 'text_final',
                  kind: 'text',
                  stepIndex: 999,
                  contentMd: action.response,
                });
              }
            }

            if (action.status === 'CANCELED' || action.status === 'INTERRUPTED') {
              terminalStatus = 'canceled';
            } else if (action.status === 'ERROR' || action.error) {
              terminalStatus = 'error';
              terminalError = action.error ?? `agy exited with status ${action.status}`;
            } else {
              terminalStatus = 'done';
            }
            break;
          }

          case 'ignore':
            break;
        }
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        let newlineIdx: number;
        while ((newlineIdx = stdoutBuffer.indexOf('\n')) !== -1) {
          const line = stdoutBuffer.slice(0, newlineIdx);
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          handleLine(line);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBuffer += chunk.toString('utf8');
      });

      let settled = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null, spawnErr?: Error) => {
        if (settled) return;
        settled = true;
        this.activeRuns.delete(params.runId);

        if (stdoutBuffer.trim()) {
          handleLine(stdoutBuffer);
          stdoutBuffer = '';
        }

        const elapsed = Number(((Date.now() - startedAt) / 1000).toFixed(2));
        const finalDuration = durationSeconds ?? elapsed;
        const nowIso = new Date().toISOString();

        if (!emittedInit && !spawnErr) {
          params.onEvent({
            type: 'run.init',
            runId: params.runId,
            roomId: params.roomId,
            botId: params.bot.id,
            messageId: params.messageId,
            conversationId,
            pid: child.pid ?? null,
            timestamp: nowIso,
          });
        }

        if (spawnErr) {
          const friendly =
            (spawnErr as NodeJS.ErrnoException).code === 'ENOENT'
              ? this.settings.transport === 'ssh'
                ? `Binary "ssh" tidak ditemukan di PATH. Pastikan OpenSSH Client terpasang di komputer ini.`
                : `Binary "${this.settings.localAgyBin}" tidak ditemukan di PATH. Install Antigravity CLI, atur koneksi ke Server Remote (SSH), atau pilih mode Auto/Simulator.`
              : spawnErr.message;
          params.onEvent({
            type: 'run.error',
            runId: params.runId,
            roomId: params.roomId,
            botId: params.bot.id,
            messageId: params.messageId,
            error: friendly,
            stderr: stderrBuffer.trim() || undefined,
            timestamp: nowIso,
          });
          resolve({
            conversationId,
            contentMd,
            thoughts: thoughts || null,
            traces,
            segments,
            usage,
            durationSeconds: finalDuration,
            status: 'error',
            errorMessage: friendly,
          });
          return;
        }

        if (entry.canceled || terminalStatus === 'canceled' || signal === 'SIGTERM' || signal === 'SIGKILL') {
          params.onEvent({
            type: 'run.done',
            runId: params.runId,
            roomId: params.roomId,
            botId: params.bot.id,
            messageId: params.messageId,
            conversationId,
            contentMd,
            usage,
            durationSeconds: finalDuration,
            status: 'canceled',
            timestamp: nowIso,
          });
          resolve({
            conversationId,
            contentMd,
            thoughts: thoughts || null,
            traces,
            segments,
            usage,
            durationSeconds: finalDuration,
            status: 'canceled',
            errorMessage: null,
          });
          return;
        }

        if (terminalStatus === 'error' || (code !== null && code !== 0)) {
          const errMsg =
            terminalError ||
            stderrBuffer.trim() ||
            `agy process exited with code ${code}`;
          params.onEvent({
            type: 'run.error',
            runId: params.runId,
            roomId: params.roomId,
            botId: params.bot.id,
            messageId: params.messageId,
            error: errMsg,
            stderr: stderrBuffer.trim() || undefined,
            timestamp: nowIso,
          });
          resolve({
            conversationId,
            contentMd,
            thoughts: thoughts || null,
            traces,
            segments,
            usage,
            durationSeconds: finalDuration,
            status: 'error',
            errorMessage: errMsg,
          });
          return;
        }

        params.onEvent({
          type: 'run.done',
          runId: params.runId,
          roomId: params.roomId,
          botId: params.bot.id,
          messageId: params.messageId,
          conversationId,
          contentMd,
          usage,
          durationSeconds: finalDuration,
          status: 'done',
          timestamp: nowIso,
        });

        resolve({
          conversationId,
          contentMd,
          thoughts: thoughts || null,
          traces,
          segments,
          usage,
          durationSeconds: finalDuration,
          status: 'done',
          errorMessage: null,
        });
      };

      child.on('error', (err) => finish(null, null, err));
      child.on('close', (code, signal) => finish(code, signal));
    });
  }
}
