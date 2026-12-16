import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'node:test';
import { shouldSubmitFromEnter } from '../../../web/src/lib/composer-keys.ts';
import {
  attachWindowDragCleanup,
  hasDraggedFiles,
  onFileDragEnter,
  onFileDragLeave,
  onFileDragOver,
  resetDragDepth,
  type DragTargetLike,
} from '../../../web/src/lib/drag-drop.ts';
import { unsegmentedTextPlacement } from '../../../web/src/lib/message-groups.ts';
import { orderOverlays, parseRoomFromUrl, planHistory, roomHref } from '../../../web/src/lib/navigation-history.ts';
import { distanceFromBottom, isNearBottom } from '../../../web/src/lib/scroll-follow.ts';
import { providerMatchesQuery, sortProvidersForDisplay } from '../../../web/src/lib/provider-catalog.ts';
import type { PiProviderOption } from '@takt/shared';

const WEB_SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../web/src');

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

it('portals ImageLightbox and FileViewerModal to document.body with viewport sizing and body scroll lock', () => {
  const lightboxSource = fs.readFileSync(path.join(WEB_SRC_DIR, 'components/ImageLightbox.tsx'), 'utf8');
  assert.match(lightboxSource, /import\s+\{\s*createPortal\s*\}\s+from\s+['"]react-dom['"]/);
  assert.match(lightboxSource, /createPortal\(content,\s*document\.body\)/);
  assert.match(lightboxSource, /fixed inset-0 z-\[90\] flex h-dvh w-screen/);
  assert.match(lightboxSource, /document\.body\.style\.overflow\s*=\s*['"]hidden['"]/);
  assert.match(lightboxSource, /max-h-\[84dvh\] max-w-\[94vw\].*object-contain/);

  const fileViewerSource = fs.readFileSync(path.join(WEB_SRC_DIR, 'components/FileViewerModal.tsx'), 'utf8');
  assert.match(fileViewerSource, /import\s+\{\s*createPortal\s*\}\s+from\s+['"]react-dom['"]/);
  assert.match(fileViewerSource, /createPortal\(content,\s*document\.body\)/);
  assert.match(fileViewerSource, /fixed inset-0 z-\[80\] flex h-dvh w-screen/);
});

it('tracks nested drag depth cleanly and clears overlays via capture-phase drop, dragend, blur, and Escape', () => {
  assert.equal(hasDraggedFiles({ types: ['Files'] }), true);
  assert.equal(hasDraggedFiles({ types: ['text/plain'] }), false);
  assert.equal(hasDraggedFiles(null), false);

  let state = resetDragDepth();
  state = onFileDragEnter(state, true);
  assert.deepEqual(state, { depth: 1, active: true });
  // Entering a child element increments depth so leaving parent does not flicker
  state = onFileDragEnter(state, true);
  assert.deepEqual(state, { depth: 2, active: true });
  state = onFileDragLeave(state, false);
  assert.deepEqual(state, { depth: 1, active: true });
  // Dragging over keeps active true
  state = onFileDragOver(state, true);
  assert.deepEqual(state, { depth: 1, active: true });
  // Leaving the container clears immediately regardless of depth
  state = onFileDragLeave({ depth: 3, active: true }, true);
  assert.deepEqual(state, { depth: 0, active: false });

  // Verify window-level capture cleanup listeners fire and unregister cleanly
  const listeners = new Map<string, Array<{ fn: EventListenerOrEventListenerObject; capture: boolean }>>();
  const fakeWindow: DragTargetLike = {
    addEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = listeners.get(type) ?? [];
      list.push({ fn: listener, capture });
      listeners.set(type, list);
    },
    removeEventListener(type, listener, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const list = listeners.get(type) ?? [];
      listeners.set(type, list.filter((entry) => entry.fn !== listener || entry.capture !== capture));
    },
  };

  let clearCount = 0;
  const detach = attachWindowDragCleanup(fakeWindow, () => { clearCount += 1; }, { includeEscape: true });

  const dropEntry = listeners.get('drop')?.[0];
  assert.equal(dropEntry?.capture, true, 'drop cleanup must listen in capture phase');
  const dragEndEntry = listeners.get('dragend')?.[0];
  assert.equal(dragEndEntry?.capture, true, 'dragend cleanup must listen in capture phase');

  (dropEntry!.fn as EventListener)({} as Event);
  (dragEndEntry!.fn as EventListener)({} as Event);
  (listeners.get('blur')![0]!.fn as EventListener)({} as Event);
  (listeners.get('keydown')![0]!.fn as EventListener)({ key: 'Enter' } as KeyboardEvent);
  assert.equal(clearCount, 3, 'non-Escape keys must not clear drag state');
  (listeners.get('keydown')![0]!.fn as EventListener)({ key: 'Escape' } as KeyboardEvent);
  assert.equal(clearCount, 4, 'Escape key must clear drag state');

  detach();
  assert.equal(listeners.get('drop')?.length ?? 0, 0);
  assert.equal(listeners.get('dragend')?.length ?? 0, 0);
  assert.equal(listeners.get('blur')?.length ?? 0, 0);
  assert.equal(listeners.get('keydown')?.length ?? 0, 0);

  // Verify App.tsx and ComposerDock.tsx both wire global cleanup and drop handoff without double uploads
  const appSource = fs.readFileSync(path.join(WEB_SRC_DIR, 'App.tsx'), 'utf8');
  assert.match(appSource, /attachWindowDragCleanup\(window,\s*clearCanvasDrag,\s*\{\s*includeEscape:\s*true\s*\}\)/);
  assert.match(appSource, /onDropHandled=\{clearCanvasDrag\}/);

  const composerSource = fs.readFileSync(path.join(WEB_SRC_DIR, 'components/ComposerDock.tsx'), 'utf8');
  assert.match(composerSource, /attachWindowDragCleanup\(window,\s*clearDragActive,\s*\{\s*includeEscape:\s*true\s*\}\)/);
  assert.match(composerSource, /onDropHandled\?\.\(\)/);
  assert.match(composerSource, /e\.stopPropagation\(\)/);
});
