import assert from 'node:assert/strict';
import { it } from 'node:test';
import { shouldSubmitFromEnter } from '../../../web/src/lib/composer-keys.ts';
import { unsegmentedTextPlacement } from '../../../web/src/lib/message-groups.ts';
import { orderOverlays, parseRoomFromUrl, planHistory, roomHref } from '../../../web/src/lib/navigation-history.ts';
import { distanceFromBottom, isNearBottom } from '../../../web/src/lib/scroll-follow.ts';
import { providerMatchesQuery, sortProvidersForDisplay } from '../../../web/src/lib/provider-catalog.ts';
import type { PiProviderOption } from '@takt/shared';

it('sends on Enter on desktop (Shift+Enter newline) and Ctrl/Cmd+Enter on touch devices', () => {
  const base = { key: 'Enter', metaKey: false, ctrlKey: false, shiftKey: false, isComposing: false };
  // Desktop (fine pointer)
  assert.equal(shouldSubmitFromEnter({ ...base, isDesktop: true }), true);
  assert.equal(shouldSubmitFromEnter({ ...base, shiftKey: true, isDesktop: true }), false);
  assert.equal(shouldSubmitFromEnter({ ...base, isComposing: true, isDesktop: true }), false);
  // Touch / mobile (coarse pointer or omitted)
  assert.equal(shouldSubmitFromEnter({ ...base, isDesktop: false }), false);
  assert.equal(shouldSubmitFromEnter(base), false);
  assert.equal(shouldSubmitFromEnter({ ...base, ctrlKey: true, isDesktop: false }), true);
  assert.equal(shouldSubmitFromEnter({ ...base, metaKey: true, isDesktop: false }), true);
  assert.equal(shouldSubmitFromEnter({ ...base, key: 'a', ctrlKey: true, isDesktop: true }), false);
});

it('keeps the opening line visible while tools are already on screen', () => {
  assert.equal(unsegmentedTextPlacement(false, true, true, true), 'before');
  assert.equal(unsegmentedTextPlacement(false, true, true, false), 'after');
  assert.equal(unsegmentedTextPlacement(true, true, true, true), 'none');
  assert.equal(unsegmentedTextPlacement(false, false, false, true), 'none');
});

it('follows the bottom only when the reader is already near it', () => {
  assert.equal(isNearBottom(distanceFromBottom(1000, 900, 80)), true);
  assert.equal(isNearBottom(distanceFromBottom(1000, 200, 80)), false);
  assert.equal(isNearBottom(96), true);
  assert.equal(isNearBottom(97), false);
});

it('plans history so Back closes the top overlay, then the child room', () => {
  const hq = { roomId: 'room_hq', overlays: [] as string[] };
  assert.deepEqual(
    planHistory({
      bootstrapped: false,
      history: null,
      desired: { roomId: 'room_child', overlays: [] },
      parentRoomId: 'room_hq',
      applyingPop: false,
    }),
    {
      type: 'seed-parent',
      parent: { roomId: 'room_hq', overlays: [] },
      child: { roomId: 'room_child', overlays: [] },
    }
  );

  assert.deepEqual(
    planHistory({
      bootstrapped: true,
      history: hq,
      desired: { roomId: 'room_hq', overlays: ['inspector'] },
      parentRoomId: null,
      applyingPop: false,
    }),
    { type: 'push', nav: { roomId: 'room_hq', overlays: ['inspector'] } }
  );

  assert.deepEqual(
    planHistory({
      bootstrapped: true,
      history: { roomId: 'room_hq', overlays: ['inspector', 'file'] },
      desired: { roomId: 'room_hq', overlays: ['inspector'] },
      parentRoomId: null,
      applyingPop: false,
    }),
    { type: 'back', steps: 1 }
  );

  assert.deepEqual(
    planHistory({
      bootstrapped: true,
      history: { roomId: 'room_child', overlays: [] },
      desired: hq,
      parentRoomId: null,
      applyingPop: false,
    }),
    { type: 'push', nav: hq }
  );

  assert.equal(
    planHistory({
      bootstrapped: true,
      history: { roomId: 'room_hq', overlays: ['inspector'] },
      desired: { roomId: 'room_hq', overlays: ['inspector'] },
      parentRoomId: null,
      applyingPop: true,
    }).type,
    'none'
  );
});

it('keeps overlay open order and reads the room from the hash or query', () => {
  assert.deepEqual(orderOverlays(['inspector'], ['inspector', 'file']), ['inspector', 'file']);
  assert.deepEqual(orderOverlays(['inspector', 'file'], ['file']), ['file']);
  assert.equal(parseRoomFromUrl('http://localhost/?room=room_old#/room/room_new'), 'room_new');
  assert.equal(parseRoomFromUrl('http://localhost/?room=room_old'), 'room_old');
  assert.equal(roomHref('http://localhost/?room=room_old', 'room_hq'), '/#/room/room_hq');
});

it('searches providers by friendly names, keywords, and custom endpoint details', () => {
  const providers: PiProviderOption[] = [
    {
      id: 'openai',
      name: 'OpenAI',
      authMethods: [
        { type: 'api_key', label: 'OpenAI API key', subscription: false },
        { type: 'oauth', label: 'OpenAI (ChatGPT subscription)', subscription: true },
      ],
      connected: false,
    },
    {
      id: 'anthropic',
      name: 'Anthropic',
      authMethods: [{ type: 'api_key', label: 'Anthropic API key', subscription: false }],
      connected: false,
    },
    {
      id: 'custom-local-lab-abcdef',
      name: 'Local Lab',
      authMethods: [{ type: 'api_key', label: 'API key', subscription: false }],
      connected: true,
      custom: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiType: 'openai-completions',
      models: ['llama3.1:8b'],
    },
  ];

  assert.equal(providerMatchesQuery(providers[0]!, 'gpt'), true);
  assert.equal(providerMatchesQuery(providers[1]!, 'claude'), true);
  assert.equal(providerMatchesQuery(providers[2]!, '11434'), true);
  assert.equal(providerMatchesQuery(providers[2]!, 'llama'), true);
  assert.equal(providerMatchesQuery(providers[1]!, 'openai'), false);
  assert.deepEqual(
    sortProvidersForDisplay(providers).map((provider) => provider.id),
    ['custom-local-lab-abcdef', 'openai', 'anthropic']
  );
});
