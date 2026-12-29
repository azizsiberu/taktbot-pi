import assert from 'node:assert/strict';
import test from 'node:test';
import { AppUpdateChecker, parseGitHubRepoFromRemote } from '../services/updates.js';
import { createUpdatesRoutes } from '../routes/updates.js';

test('parseGitHubRepoFromRemote parses HTTPS and SSH GitHub remotes', () => {
  assert.equal(parseGitHubRepoFromRemote('https://github.com/azizsiberu/taktbot-pi.git'), 'azizsiberu/taktbot-pi');
  assert.equal(parseGitHubRepoFromRemote('https://github.com/azizsiberu/taktbot-pi'), 'azizsiberu/taktbot-pi');
  assert.equal(parseGitHubRepoFromRemote('git@github.com:azizsiberu/taktbot-pi.git'), 'azizsiberu/taktbot-pi');
  assert.equal(parseGitHubRepoFromRemote('ssh://git@github.com/azizsiberu/taktbot-pi.git'), 'azizsiberu/taktbot-pi');
  assert.equal(parseGitHubRepoFromRemote('https://gitlab.com/someone/repo.git'), null);
});

test('AppUpdateChecker detects updates via GitHub API, caches results, and honors force refresh', async () => {
  let fetchCalls = 0;
  const fakeFetch: typeof fetch = async (input) => {
    fetchCalls += 1;
    assert.match(String(input), /api\.github\.com\/repos\/azizsiberu\/taktbot-pi\/compare\/aaaa111111111111111111111111111111111111\.\.\.main/);
    return new Response(
      JSON.stringify({
        ahead_by: 2,
        html_url: 'https://github.com/azizsiberu/taktbot-pi/compare/aaaa111...main',
        commits: [
          {
            sha: 'bbbb222222222222222222222222222222222222',
            html_url: 'https://github.com/azizsiberu/taktbot-pi/commit/bbbb222222222222222222222222222222222222',
            commit: { message: 'fix: first change\n\nLonger body', author: { name: 'Dev', date: '2026-12-28T10:00:00Z' } },
            author: { login: 'azizsiberu' },
          },
          {
            sha: 'cccc333333333333333333333333333333333333',
            html_url: 'https://github.com/azizsiberu/taktbot-pi/commit/cccc333333333333333333333333333333333333',
            commit: { message: 'feat: latest update', author: { name: 'Dev', date: '2026-12-29T01:00:00Z' } },
            author: { login: 'azizsiberu' },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const checker = new AppUpdateChecker({
    defaultRepo: 'azizsiberu/taktbot-pi',
    repoRoot: '/fake',
    fetchImpl: fakeFetch,
    env: {},
    gitExec: async (args) => {
      if (args[0] === 'rev-parse') return 'aaaa111111111111111111111111111111111111';
      if (args[0] === 'remote') return 'https://github.com/azizsiberu/taktbot-pi.git';
      return '';
    },
  });

  const first = await checker.check();
  assert.equal(first.hasUpdate, true);
  assert.equal(first.behindBy, 2);
  assert.equal(first.source, 'github-api');
  assert.equal(first.currentShortSha, 'aaaa111');
  assert.equal(first.latestShortSha, 'cccc333');
  assert.equal(first.commits.length, 2);
  assert.equal(first.commits[0].message, 'feat: latest update');
  assert.equal(first.commits[1].message, 'fix: first change');
  assert.equal(fetchCalls, 1);

  // Cached call should not re-fetch
  await checker.check();
  assert.equal(fetchCalls, 1);

  // Force refresh bypasses cache via route
  const app = createUpdatesRoutes({ checker });
  const res = await app.request('/check?force=1');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { hasUpdate: boolean; behindBy: number };
  assert.equal(body.hasUpdate, true);
  assert.equal(body.behindBy, 2);
  assert.equal(fetchCalls, 2);
});

test('AppUpdateChecker falls back to local git ls-remote/fetch/log when GitHub API fails', async () => {
  const checker = new AppUpdateChecker({
    defaultRepo: 'azizsiberu/taktbot-pi',
    repoRoot: '/fake',
    env: {},
    fetchImpl: async () => new Response('Not Found', { status: 404 }),
    gitExec: async (args) => {
      if (args[0] === 'rev-parse') return 'aaaa111111111111111111111111111111111111';
      if (args[0] === 'remote') return 'git@github.com:azizsiberu/taktbot-pi.git';
      if (args[0] === 'ls-remote') return 'dddd444444444444444444444444444444444444\trefs/heads/main';
      if (args[0] === 'fetch') return '';
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'log') {
        return 'dddd444444444444444444444444444444444444\x1ffix: private repo update\x1fAziz\x1f2026-12-29T02:00:00Z';
      }
      return '';
    },
  });

  const status = await checker.check({ force: true });
  assert.equal(status.hasUpdate, true);
  assert.equal(status.source, 'git-local');
  assert.equal(status.behindBy, 1);
  assert.equal(status.latestShortSha, 'dddd444');
  assert.equal(status.commits[0].message, 'fix: private repo update');
});

test('AppUpdateChecker reports disabled cleanly when TAKT_UPDATE_DISABLED=1', async () => {
  const checker = new AppUpdateChecker({
    defaultRepo: 'azizsiberu/taktbot-pi',
    env: { TAKT_UPDATE_DISABLED: '1' },
  });
  const status = await checker.check();
  assert.equal(status.hasUpdate, false);
  assert.equal(status.source, 'unavailable');
});
