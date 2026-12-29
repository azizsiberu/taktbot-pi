import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppUpdateCommit, AppUpdateStatus } from '@takt/shared';

const execFile = promisify(execFileCb);

const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_COMMITS = 20;

export interface UpdateCheckerOptions {
  defaultRepo: string;
  defaultBranch?: string;
  repoRoot?: string;
  cacheTtlMs?: number;
  fetchImpl?: typeof fetch;
  gitExec?: (args: string[], cwd: string) => Promise<string>;
  env?: NodeJS.ProcessEnv;
}

export function parseGitHubRepoFromRemote(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;

  // HTTPS: https://github.com/owner/repo.git
  const httpsMatch = /^https?:\/\/(?:[^@/]+@)?github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpsMatch) return httpsMatch[1];

  // SSH: git@github.com:owner/repo.git or ssh://git@github.com/owner/repo.git
  const sshMatch = /^(?:git@|ssh:\/\/git@)github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshMatch) return sshMatch[1];

  return null;
}

function shortSha(sha: string | null): string | null {
  return sha ? sha.slice(0, 7) : null;
}

function findGitRepoRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function firstLine(message: string): string {
  return (message.split(/\r?\n/)[0] ?? '').trim() || 'Commit update';
}

async function defaultGitExec(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFile('git', args, {
    cwd,
    timeout: REQUEST_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

export class AppUpdateChecker {
  private readonly defaultRepo: string;
  private readonly defaultBranch: string;
  private readonly explicitRoot?: string;
  private readonly cacheTtlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly gitExec: (args: string[], cwd: string) => Promise<string>;
  private readonly env: NodeJS.ProcessEnv;
  private cache: { fetchedAt: number; status: AppUpdateStatus } | null = null;

  constructor(options: UpdateCheckerOptions) {
    this.defaultRepo = options.defaultRepo;
    this.defaultBranch = options.defaultBranch ?? 'main';
    this.explicitRoot = options.repoRoot;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.gitExec = options.gitExec ?? defaultGitExec;
    this.env = options.env ?? process.env;
  }

  private resolveRepoRoot(): string | null {
    if (this.explicitRoot) return this.explicitRoot;
    return findGitRepoRoot(process.cwd());
  }

  private async resolveCurrentSha(repoRoot: string | null): Promise<string | null> {
    const envSha =
      this.env.TAKT_COMMIT_SHA?.trim() ||
      this.env.RAILWAY_GIT_COMMIT_SHA?.trim() ||
      this.env.VERCEL_GIT_COMMIT_SHA?.trim() ||
      this.env.RENDER_GIT_COMMIT?.trim() ||
      '';
    if (envSha) return envSha;
    if (!repoRoot) return null;
    try {
      const sha = await this.gitExec(['rev-parse', 'HEAD'], repoRoot);
      return sha || null;
    } catch {
      return null;
    }
  }

  private async resolveRepoSlug(repoRoot: string | null): Promise<string> {
    const envRepo = this.env.TAKT_UPDATE_REPO?.trim();
    if (envRepo) return envRepo;
    if (repoRoot) {
      try {
        const remote = await this.gitExec(['remote', 'get-url', 'origin'], repoRoot);
        const parsed = parseGitHubRepoFromRemote(remote);
        if (parsed) return parsed;
      } catch {
        // Fall through to defaultRepo.
      }
    }
    return this.defaultRepo;
  }

  private resolveBranch(): string {
    return this.env.TAKT_UPDATE_BRANCH?.trim() || this.defaultBranch;
  }

  private resolveToken(): string {
    return this.env.TAKT_UPDATE_TOKEN?.trim() || this.env.GITHUB_TOKEN?.trim() || '';
  }

  async check(options?: { force?: boolean }): Promise<AppUpdateStatus> {
    const checkedAt = new Date().toISOString();
    const branch = this.resolveBranch();

    if (this.env.TAKT_UPDATE_DISABLED === '1' || this.env.TAKT_UPDATE_DISABLED === 'true') {
      return {
        repo: this.env.TAKT_UPDATE_REPO?.trim() || this.defaultRepo,
        branch,
        currentSha: null,
        latestSha: null,
        currentShortSha: null,
        latestShortSha: null,
        hasUpdate: false,
        behindBy: 0,
        commits: [],
        compareUrl: null,
        checkedAt,
        source: 'unavailable',
        error: 'Update checks are disabled.',
      };
    }

    if (!options?.force && this.cache && Date.now() - this.cache.fetchedAt < this.cacheTtlMs) {
      return this.cache.status;
    }

    const repoRoot = this.resolveRepoRoot();
    const [repo, currentSha] = await Promise.all([
      this.resolveRepoSlug(repoRoot),
      this.resolveCurrentSha(repoRoot),
    ]);

    let status: AppUpdateStatus | null = null;
    let apiError: string | null = null;

    if (currentSha) {
      try {
        status = await this.checkViaGitHubApi(repo, branch, currentSha, checkedAt);
      } catch (err) {
        apiError = err instanceof Error ? err.message : 'GitHub API check failed.';
      }
    }

    if (!status && repoRoot) {
      try {
        status = await this.checkViaLocalGit(repoRoot, repo, branch, currentSha, checkedAt);
      } catch (err) {
        const gitError = err instanceof Error ? err.message : 'Git update check failed.';
        apiError = apiError ? `${apiError} | ${gitError}` : gitError;
      }
    }

    if (!status) {
      status = {
        repo,
        branch,
        currentSha,
        latestSha: null,
        currentShortSha: shortSha(currentSha),
        latestShortSha: null,
        hasUpdate: false,
        behindBy: 0,
        commits: [],
        compareUrl: null,
        checkedAt,
        source: 'unavailable',
        error: apiError ?? 'Could not determine current commit SHA to check for updates.',
      };
    }

    this.cache = { fetchedAt: Date.now(), status };
    return status;
  }

  private async checkViaGitHubApi(
    repo: string,
    branch: string,
    currentSha: string,
    checkedAt: string
  ): Promise<AppUpdateStatus> {
    const token = this.resolveToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const url = `https://api.github.com/repos/${repo}/compare/${encodeURIComponent(currentSha)}...${encodeURIComponent(branch)}`;
      const res = await this.fetchImpl(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'takt-update-checker',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`GitHub API returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        ahead_by?: number;
        html_url?: string;
        commits?: Array<{
          sha?: string;
          html_url?: string;
          commit?: {
            message?: string;
            author?: { name?: string; date?: string };
          };
          author?: { login?: string } | null;
        }>;
      };

      const rawCommits = Array.isArray(data.commits) ? data.commits : [];
      const behindBy = typeof data.ahead_by === 'number' ? data.ahead_by : rawCommits.length;
      const latestCommit = rawCommits.length > 0 ? rawCommits[rawCommits.length - 1] : null;
      const latestSha = latestCommit?.sha || currentSha;
      const commits: AppUpdateCommit[] = [...rawCommits]
        .reverse()
        .slice(0, MAX_COMMITS)
        .filter((item): item is NonNullable<typeof item> & { sha: string } => typeof item.sha === 'string')
        .map((item) => ({
          sha: item.sha,
          shortSha: item.sha.slice(0, 7),
          message: firstLine(item.commit?.message ?? ''),
          author: item.author?.login ?? item.commit?.author?.name ?? null,
          date: item.commit?.author?.date ?? null,
          url: item.html_url ?? `https://github.com/${repo}/commit/${item.sha}`,
        }));

      return {
        repo,
        branch,
        currentSha,
        latestSha,
        currentShortSha: shortSha(currentSha),
        latestShortSha: shortSha(latestSha),
        hasUpdate: behindBy > 0,
        behindBy: Math.max(0, behindBy),
        commits,
        compareUrl:
          behindBy > 0
            ? data.html_url ?? `https://github.com/${repo}/compare/${currentSha.slice(0, 7)}...${branch}`
            : null,
        checkedAt,
        source: 'github-api',
        error: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async checkViaLocalGit(
    repoRoot: string,
    repo: string,
    branch: string,
    currentSha: string | null,
    checkedAt: string
  ): Promise<AppUpdateStatus> {
    if (!currentSha) {
      throw new Error('Current git commit SHA is unavailable.');
    }

    const lsOut = await this.gitExec(['ls-remote', 'origin', `refs/heads/${branch}`], repoRoot);
    const latestSha = lsOut.split(/\s+/)[0]?.trim() || null;
    if (!latestSha) {
      throw new Error(`Could not resolve remote branch "${branch}".`);
    }

    if (latestSha === currentSha) {
      return {
        repo,
        branch,
        currentSha,
        latestSha,
        currentShortSha: shortSha(currentSha),
        latestShortSha: shortSha(latestSha),
        hasUpdate: false,
        behindBy: 0,
        commits: [],
        compareUrl: null,
        checkedAt,
        source: 'git-local',
        error: null,
      };
    }

    let commits: AppUpdateCommit[] = [];
    let behindBy = 1;
    try {
      await this.gitExec(['fetch', '--quiet', 'origin', branch], repoRoot);
      const countOut = await this.gitExec(['rev-list', '--count', `${currentSha}..${latestSha}`], repoRoot);
      const parsedCount = Number.parseInt(countOut, 10);
      if (Number.isFinite(parsedCount) && parsedCount >= 0) {
        behindBy = parsedCount;
      }
      if (behindBy > 0) {
        const logOut = await this.gitExec(
          ['log', '-n', String(MAX_COMMITS), '--format=%H%x1f%s%x1f%an%x1f%aI', `${currentSha}..${latestSha}`],
          repoRoot
        );
        commits = logOut
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const [sha, message, author, date] = line.split('\x1f');
            return {
              sha: sha ?? '',
              shortSha: (sha ?? '').slice(0, 7),
              message: (message ?? '').trim() || 'Commit update',
              author: author?.trim() || null,
              date: date?.trim() || null,
              url: sha ? `https://github.com/${repo}/commit/${sha}` : null,
            };
          })
          .filter((item) => item.sha.length > 0);
      }
    } catch {
      // Keep hasUpdate: true with latestSha even if fetch/log isn't permitted.
    }

    return {
      repo,
      branch,
      currentSha,
      latestSha,
      currentShortSha: shortSha(currentSha),
      latestShortSha: shortSha(latestSha),
      hasUpdate: behindBy > 0,
      behindBy: Math.max(0, behindBy),
      commits,
      compareUrl:
        behindBy > 0
          ? `https://github.com/${repo}/compare/${currentSha.slice(0, 7)}...${latestSha.slice(0, 7)}`
          : null,
      checkedAt,
      source: 'git-local',
      error: null,
    };
  }
}
