import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { RefreshCw, ServerCrash } from 'lucide-react';
import {
  DEFAULT_APP_NAME,
  type ActiveRunInfo,
  type PiModelOption,
  type AppBranding,
  type AppUpdateStatus,
  type AuthUser,
  type BackgroundJob,
  type Bot,
  type BotWorkspaceMeta,
  type CreateBotInput,
  type CreateRoomInput,
  type HealthResponse,
  type McpAuthRequest,
  type Message,
  type Room,
  type SecretRequest,
  type SecretScope,
  type TaktSseEvent,
  type UpdateBotInput,
  type UsageResponse,
} from '@takt/shared';
import { api, subscribeRoomEvents, subscribeRunStream, subscribeWorkspaceEvents } from './lib/api';
import {
  orderOverlays,
  parseRoomFromUrl,
  planHistory,
  readTaktNav,
  roomHref,
} from './lib/navigation-history';
import { notifyBackgroundCompletion, requestNotificationPermissionIfNeeded } from './lib/notifications';
import { describeToolTraceActivity } from './lib/live-activity';
import {
  attachWindowDragCleanup,
  hasDraggedFiles,
  onFileDragEnter,
  onFileDragLeave,
  onFileDragOver,
  resetDragDepth,
  type DragDepthState,
} from './lib/drag-drop';
import { ActiveJobsBar } from './components/ActiveJobsBar';
import { AuthGate } from './components/AuthGate';
import { LeftRail } from './components/LeftRail';
import { CanvasHeader } from './components/CanvasHeader';
import { MessageStream } from './components/MessageStream';
import { ComposerDock } from './components/ComposerDock';
import { RightInspector } from './components/RightInspector';
import { CommandPalette } from './components/CommandPalette';
import { Sheet } from './components/ui/Sheet';
import { SettingsModal } from './components/SettingsModal';
import { AppLockScreen } from './components/AppLockScreen';
import { BotModal } from './components/BotModal';
import { RoomModal } from './components/RoomModal';
import { ExtensionsModal, type ExtensionsTab } from './components/ExtensionsModal';
import { UsageModal } from './components/UsageModal';

import { ProviderConnectionsModal } from './components/ProviderConnectionsModal';
import { ConnectionWarningBanner } from './components/ConnectionWarningBanner';
import { FileViewerModal } from './components/FileViewerModal';
import { SecretsModal } from './components/SecretsModal';
import { RoutinesModal } from './components/RoutinesModal';
import { BrandingModal } from './components/BrandingModal';
import { UpdateModal } from './components/UpdateModal';
import { KnowledgeModal, type KnowledgeDraftInit } from './components/KnowledgeModal';

const ROOM_PAGE_LIMIT = 50;
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'takt.sidebarCollapsed';
const ACTIVE_ROOM_STORAGE_KEY = 'takt.activeRoomId';

interface RoomMessagesBucket {
  items: Message[];
  hasMore: boolean;
  nextCursor: string | null;
  loaded: boolean;
  loadingMore: boolean;
}

const EMPTY_MESSAGES: Message[] = [];

export function App() {
  const [authState, setAuthState] = useState<'checking' | 'offline' | 'setup' | 'locked' | 'ready'>('checking');
  const [serverOffline, setServerOffline] = useState(false);
  const [recheckingConnection, setRecheckingConnection] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [bots, setBots] = useState<Bot[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [workspaceMeta, setWorkspaceMeta] = useState<BotWorkspaceMeta | null>(null);
  const [messagesByRoom, setMessagesByRoom] = useState<Record<string, RoomMessagesBucket>>({});
  const [activeRuns, setActiveRuns] = useState<ActiveRunInfo[]>([]);
  const [roomJobs, setRoomJobs] = useState<BackgroundJob[]>([]);
  const [secretRequests, setSecretRequests] = useState<SecretRequest[]>([]);
  const [mcpAuthRequests, setMcpAuthRequests] = useState<McpAuthRequest[]>([]);
  const consecutiveHealthFailuresRef = useRef(0);
  const [sending, setSending] = useState(false);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  // Hidden by default for a clean, approachable chat experience (toggle via header pill or Cmd+I)
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [appLocked, setAppLocked] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [botModalState, setBotModalState] = useState<{ open: boolean; bot: Bot | null }>({
    open: false,
    bot: null,
  });
  const [extensionsModal, setExtensionsModal] = useState<{
    open: boolean;
    tab: ExtensionsTab;
  }>({ open: false, tab: 'plugins-mcp' });
  const [piModels, setPiModels] = useState<PiModelOption[]>([]);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [usageModalOpen, setUsageModalOpen] = useState(false);
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [brandingModalOpen, setBrandingModalOpen] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<AppUpdateStatus | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [refreshingUpdate, setRefreshingUpdate] = useState(false);

  const checkForUpdates = useCallback(async (force = false) => {
    setRefreshingUpdate(true);
    try {
      const next = await api.checkUpdates(force);
      setUpdateStatus(next);
    } catch {
      // Non-fatal: silently ignore network errors when checking for updates.
    } finally {
      setRefreshingUpdate(false);
    }
  }, []);

  useEffect(() => {
    void checkForUpdates(false);
    const timer = window.setInterval(() => {
      void checkForUpdates(false);
    }, 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [checkForUpdates]);
  const [branding, setBranding] = useState<AppBranding>({
    appName: DEFAULT_APP_NAME,
    iconType: 'default',
    presetId: null,
    faviconUrl: null,
    updatedAt: null,
  });
  const [secretsModalOpen, setSecretsModalOpen] = useState(false);
  const [knowledgeModal, setKnowledgeModal] = useState<{
    open: boolean;
    entryId?: string | null;
    draft?: KnowledgeDraftInit | null;
  }>({ open: false });
  const [memoryRefreshTick, setMemoryRefreshTick] = useState(0);
  const [remoteRoomSteps, setRemoteRoomSteps] = useState<Record<string, string>>({});
  const [routinesModalOpen, setRoutinesModalOpen] = useState(false);
  const [failedRoutineCount, setFailedRoutineCount] = useState(0);
  const [fileViewer, setFileViewer] = useState<{
    botId: string;
    filePath: string;
    label?: string;
  } | null>(null);
  const [roomModalOpen, setRoomModalOpen] = useState(false);
  const [composerFocusTick, setComposerFocusTick] = useState(0);
  const [replyToMessage, setReplyToMessage] = useState<Message | null>(null);
  const [externalDraft, setExternalDraft] = useState<string | null>(null);
  const [droppedFiles, setDroppedFiles] = useState<File[] | null>(null);
  const [canvasDragOver, setCanvasDragOver] = useState(false);
  const canvasDragStateRef = useRef<DragDepthState>(resetDragDepth());

  const clearCanvasDrag = useCallback(() => {
    canvasDragStateRef.current = resetDragDepth();
    setCanvasDragOver(false);
  }, []);

  useEffect(() => {
    return attachWindowDragCleanup(window, clearCanvasDrag, { includeEscape: true });
  }, [clearCanvasDrag]);

  useEffect(() => {
    clearCanvasDrag();
  }, [activeRoomId, clearCanvasDrag]);

  const [composerOverlays, setComposerOverlays] = useState({
    mentions: false,
    modelMenu: false,
    actions: false,
  });
  const [historyTicks, setHistoryTicks] = useState({
    closeMention: 0,
    openMention: 0,
    closeModel: 0,
    openModel: 0,
    closeActions: 0,
    openActions: 0,
  });

  const activeStreamsRef = useRef<Map<string, () => void>>(new Map());
  const activeRoomIdRef = useRef<string | null>(null);
  activeRoomIdRef.current = activeRoomId;
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const historyReadyRef = useRef(false);
  const applyingPopRef = useRef(false);
  const pendingOverlayBackRef = useRef(0);
  const overlayStackRef = useRef<string[]>([]);
  const lastHistoryPlanRef = useRef('');
  const roomFetchSeqRef = useRef<Map<string, number>>(new Map());
  const activeBucket = activeRoomId ? messagesByRoom[activeRoomId] : undefined;
  const messages = activeBucket?.items ?? EMPTY_MESSAGES;
  const roomHistoryLoading = Boolean(activeRoomId && !activeBucket?.loaded);
  const roomHasMore = Boolean(activeBucket?.hasMore);
  const roomLoadingMore = Boolean(activeBucket?.loadingMore);
  const messagesByRoomRef = useRef<Record<string, RoomMessagesBucket>>(messagesByRoom);
  messagesByRoomRef.current = messagesByRoom;
  const messagesRef = useRef<Message[]>(EMPTY_MESSAGES);
  messagesRef.current = messages;
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);

  const onComposerOverlay = useCallback(
    (id: 'mentions' | 'model-menu' | 'actions', open: boolean) => {
      const key = id === 'model-menu' ? 'modelMenu' : id === 'actions' ? 'actions' : 'mentions';
      setComposerOverlays((prev) => (prev[key] === open ? prev : { ...prev, [key]: open }));
    },
    []
  );

  useEffect(() => {
    if (authState !== 'ready') return;
    try {
      const enabled = window.localStorage.getItem('takt.appLock') === '1';
      const unlocked = window.sessionStorage.getItem('takt.unlocked') === '1';
      setAppLocked(enabled && !unlocked);
    } catch {
      setAppLocked(false);
    }
  }, [authState]);

  const overlayKey = [
    mobileMenuOpen ? 'mobile-menu' : '',
    inspectorOpen ? 'inspector' : '',
    settingsOpen ? 'settings' : '',
    paletteOpen ? 'palette' : '',
    botModalState.open ? 'bot' : '',
    extensionsModal.open ? 'extensions' : '',
    usageModalOpen ? 'usage' : '',
    connectionModalOpen ? 'connection' : '',
    brandingModalOpen ? 'branding' : '',
    secretsModalOpen ? 'secrets' : '',
    knowledgeModal.open ? 'knowledge' : '',
    routinesModalOpen ? 'routines' : '',
    fileViewer ? 'file' : '',
    roomModalOpen ? 'room' : '',
    composerOverlays.mentions ? 'mentions' : '',
    composerOverlays.modelMenu ? 'model-menu' : '',
    composerOverlays.actions ? 'actions' : '',
  ]
    .filter(Boolean)
    .join('|');

  const openOverlayIds = useMemo(() => overlayKey.split('|').filter(Boolean), [overlayKey]);

  useEffect(() => {
    const applyNavOverlays = (overlays: string[]) => {
      const open = new Set(overlays);
      setMobileMenuOpen(open.has('mobile-menu'));
      setInspectorOpen(open.has('inspector'));
      setSettingsOpen(open.has('settings'));
      setPaletteOpen(open.has('palette'));
      setBotModalState((prev) => (prev.open === open.has('bot') ? prev : { ...prev, open: open.has('bot') }));
      setExtensionsModal((prev) =>
        prev.open === open.has('extensions') ? prev : { ...prev, open: open.has('extensions') }
      );
      setUsageModalOpen(open.has('usage'));
      setConnectionModalOpen(open.has('connection'));
      setBrandingModalOpen(open.has('branding'));
      setSecretsModalOpen(open.has('secrets'));
      setKnowledgeModal((prev) =>
        prev.open === open.has('knowledge') ? prev : { open: open.has('knowledge') }
      );
      setRoutinesModalOpen(open.has('routines'));
      if (!open.has('file')) setFileViewer(null);
      setRoomModalOpen(open.has('room'));
      setComposerOverlays({
        mentions: open.has('mentions'),
        modelMenu: open.has('model-menu'),
        actions: open.has('actions'),
      });
      setHistoryTicks((prev) => ({
        closeMention: prev.closeMention + (open.has('mentions') ? 0 : 1),
        openMention: prev.openMention + (open.has('mentions') ? 1 : 0),
        closeModel: prev.closeModel + (open.has('model-menu') ? 0 : 1),
        openModel: prev.openModel + (open.has('model-menu') ? 1 : 0),
        closeActions: prev.closeActions + (open.has('actions') ? 0 : 1),
        openActions: prev.openActions + (open.has('actions') ? 1 : 0),
      }));
    };

    const onPop = (event: PopStateEvent) => {
      const nav = readTaktNav(event.state);
      if (!nav?.roomId) return;
      if (pendingOverlayBackRef.current > 0) {
        pendingOverlayBackRef.current -= 1;
        // Programmatic overlay-close back: never let it hijack activeRoomId if the user switched threads
        const currentRoomId = activeRoomIdRef.current;
        if (currentRoomId && nav.roomId !== currentRoomId) {
          window.history.replaceState(
            { takt: { roomId: currentRoomId, overlays: overlayStackRef.current } },
            '',
            roomHref(window.location.href, currentRoomId)
          );
        }
        return;
      }
      applyingPopRef.current = true;
      overlayStackRef.current = nav.overlays;
      setActiveRoomId(nav.roomId);
      applyNavOverlays(nav.overlays);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (!activeRoomId) return;
    try {
      window.localStorage.setItem(ACTIVE_ROOM_STORAGE_KEY, activeRoomId);
    } catch {
      // ignore storage errors
    }
  }, [activeRoomId]);

  useEffect(() => {
    if (authState !== 'ready' || !activeRoomId) return;

    const isApplyingPop = applyingPopRef.current;
    applyingPopRef.current = false;

    const existing = readTaktNav(window.history.state);
    if (!historyReadyRef.current && existing?.roomId === activeRoomId) {
      historyReadyRef.current = true;
      if (existing.overlays.length > 0) {
        window.history.replaceState(
          { takt: { roomId: existing.roomId, overlays: [] } },
          '',
          roomHref(window.location.href, existing.roomId)
        );
      }
    }

    const ordered = orderOverlays(overlayStackRef.current, openOverlayIds);
    overlayStackRef.current = ordered;
    const parentRoomId =
      roomsRef.current.find((room) => room.id === activeRoomId)?.parentRoomId ?? null;
    const plan = planHistory({
      bootstrapped: historyReadyRef.current,
      history: readTaktNav(window.history.state),
      desired: { roomId: activeRoomId, overlays: ordered },
      parentRoomId,
      applyingPop: isApplyingPop,
    });
    const planKey = JSON.stringify(plan);
    if (planKey === lastHistoryPlanRef.current) return;
    lastHistoryPlanRef.current = planKey;

    if (plan.type === 'none') {
      historyReadyRef.current = true;
      return;
    }
    if (plan.type === 'back') {
      pendingOverlayBackRef.current += 1;
      window.history.go(-plan.steps);
      return;
    }
    if (plan.type === 'seed-parent') {
      window.history.replaceState(
        { takt: plan.parent },
        '',
        roomHref(window.location.href, plan.parent.roomId)
      );
      window.history.pushState(
        { takt: plan.child },
        '',
        roomHref(window.location.href, plan.child.roomId)
      );
      historyReadyRef.current = true;
      return;
    }
    const href = roomHref(window.location.href, plan.nav.roomId);
    if (plan.type === 'replace') {
      window.history.replaceState({ takt: plan.nav }, '', href);
    } else {
      window.history.pushState({ takt: plan.nav }, '', href);
    }
    historyReadyRef.current = true;
  }, [authState, activeRoomId, openOverlayIds]);

  useEffect(() => {
    let active = true;
    void api
      .getBranding()
      .then((res) => {
        if (active) setBranding(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const appTitle = branding.appName.trim() || DEFAULT_APP_NAME;
    document.title = `${appTitle} - Multi-Bot Agent Workspace`;

    const href = branding.faviconUrl || '/favicon.svg';
    let iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!iconLink) {
      iconLink = document.createElement('link');
      iconLink.rel = 'icon';
      document.head.appendChild(iconLink);
    }
    iconLink.href = href;
    if (branding.iconType === 'custom') {
      iconLink.removeAttribute('type');
    } else {
      iconLink.type = 'image/svg+xml';
    }

    const appleLink = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (appleLink) {
      appleLink.href = branding.pwaIcon192Url || branding.faviconUrl || '/apple-touch-icon.png';
    }

    let appleTitleMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="apple-mobile-web-app-title"]'
    );
    if (!appleTitleMeta) {
      appleTitleMeta = document.createElement('meta');
      appleTitleMeta.name = 'apple-mobile-web-app-title';
      document.head.appendChild(appleTitleMeta);
    }
    appleTitleMeta.content = appTitle;
  }, [branding]);

  useEffect(() => {
    if (authState !== 'ready') return;
    let active = true;
    const syncFailedRoutines = () => {
      void api
        .getRoutines()
        .then((res) => {
          if (!active) return;
          const count = res.routines.filter((r) => r.lastStatus === 'error').length;
          setFailedRoutineCount(count);
        })
        .catch(() => {});
    };
    syncFailedRoutines();
    const timer = window.setInterval(syncFailedRoutines, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [authState]);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) ?? null,
    [rooms, activeRoomId]
  );

  const threadRooms = useMemo(() => {
    if (!activeRoom) return [];
    const list =
      activeRoom.type === 'direct' && activeRoom.defaultBotId
        ? rooms.filter(
            (r) => r.type === 'direct' && r.defaultBotId === activeRoom.defaultBotId
          )
        : (() => {
            const rootId = activeRoom.parentRoomId ?? activeRoom.id;
            return rooms.filter((r) => r.id === rootId || r.parentRoomId === rootId);
          })();
    return [...list].sort((a, b) => {
      const aMain = a.isMainThread ?? !a.parentRoomId;
      const bMain = b.isMainThread ?? !b.parentRoomId;
      if (aMain !== bMain) return aMain ? -1 : 1;
      const aAct = a.lastMessageAt ?? a.createdAt;
      const bAct = b.lastMessageAt ?? b.createdAt;
      return bAct.localeCompare(aAct);
    });
  }, [activeRoom, rooms]);

  const selectedBot = useMemo(() => {
    if (selectedBotId && botsById.has(selectedBotId)) {
      return botsById.get(selectedBotId) ?? null;
    }
    if (activeRoom?.defaultBotId && botsById.has(activeRoom.defaultBotId)) {
      return botsById.get(activeRoom.defaultBotId) ?? null;
    }
    return bots[0] ?? null;
  }, [selectedBotId, botsById, activeRoom, bots]);

  const roomActiveRuns = useMemo(
    () => activeRuns.filter((r) => r.roomId === activeRoomId),
    [activeRuns, activeRoomId]
  );

  const roomSecretRequests = useMemo(
    () => secretRequests.filter((req) => req.roomId === activeRoomId),
    [secretRequests, activeRoomId]
  );

  const roomMcpAuthRequests = useMemo(
    () => mcpAuthRequests.filter((req) => req.roomId === activeRoomId),
    [mcpAuthRequests, activeRoomId]
  );

  const pendingSecretRoomIds = useMemo(
    () =>
      new Set([
        ...secretRequests.filter((req) => req.status === 'pending').map((req) => req.roomId),
        ...mcpAuthRequests.filter((req) => req.status === 'pending').map((req) => req.roomId),
      ]),
    [secretRequests, mcpAuthRequests]
  );

  const hasPendingRoomSecret = useMemo(
    () =>
      roomSecretRequests.some((req) => req.status === 'pending') ||
      roomMcpAuthRequests.some((req) => req.status === 'pending'),
    [roomSecretRequests, roomMcpAuthRequests]
  );

  const upsertSecretRequest = useCallback((nextReq: SecretRequest) => {
    setSecretRequests((prev) => {
      const idx = prev.findIndex((r) => r.id === nextReq.id);
      if (idx === -1) return [...prev, nextReq];
      const next = [...prev];
      next[idx] = nextReq;
      return next;
    });
  }, []);

  const upsertMcpAuthRequest = useCallback((nextReq: McpAuthRequest) => {
    setMcpAuthRequests((prev) => {
      const idx = prev.findIndex((r) => r.id === nextReq.id);
      if (idx === -1) return [...prev, nextReq];
      const next = [...prev];
      next[idx] = nextReq;
      return next;
    });
  }, []);

  const handleSelectBotFromStream = useCallback((id: string) => {
    setSelectedBotId(id);
    setInspectorOpen(true);
  }, []);

  const handleOpenFileViewer = useCallback((botId: string, filePath: string, label?: string) => {
    setFileViewer({ botId, filePath, label });
  }, []);

  const handleReplyFromStream = useCallback((msg: Message) => {
    setReplyToMessage(msg);
    setComposerFocusTick((n) => n + 1);
  }, []);

  const handleQuickPrompt = useCallback((prompt: string) => {
    setExternalDraft(prompt);
  }, []);

  const handleSubmitSecretRequest = useCallback(
    async (requestId: string, value: string, scope: SecretScope) => {
      const res = await api.submitSecretRequest(requestId, { value, scope });
      upsertSecretRequest(res.request);
    },
    [upsertSecretRequest]
  );

  const handleSkipSecretRequest = useCallback(
    async (requestId: string) => {
      const res = await api.skipSecretRequest(requestId);
      upsertSecretRequest(res.request);
    },
    [upsertSecretRequest]
  );

  const handleSkipMcpAuthRequest = useCallback(
    async (requestId: string) => {
      const res = await api.skipMcpAuthRequest(requestId);
      upsertMcpAuthRequest(res.request);
    },
    [upsertMcpAuthRequest]
  );

  const refreshPiModels = useCallback(async (force = false) => {
    try {
      const result = await api.getPiModels(undefined, force);
      setPiModels(result.models);
    } catch {
      setPiModels([]);
    }
  }, []);

  const loadWorkspace = useCallback(async () => {
    try {
      const [healthRes, botsRes, roomsRes, piModelsRes, secretReqRes, mcpReqRes] = await Promise.all([
        api.getHealth(),
        api.getBots(),
        api.getRooms(),
        api.getPiModels().catch(() => null),
        api.getSecretRequests().catch(() => null),
        api.getMcpAuthRequests().catch(() => null),
      ]);
      setServerOffline(false);
      setHealth(healthRes);
      setActiveRuns(healthRes.activeRuns);
      setBots(botsRes.bots);
      const openId = activeRoomIdRef.current;
      setRooms(
        roomsRes.rooms.map((room) =>
          room.id === openId ? { ...room, unreadCount: 0 } : room
        )
      );
      if (piModelsRes) {
        setPiModels(piModelsRes.models);
      }
      if (secretReqRes) {
        setSecretRequests(secretReqRes.requests);
      }
      if (mcpReqRes) {
        setMcpAuthRequests(mcpReqRes.requests);
      }

      // Fetch usage asynchronously so initial paint stays instant
      void api
        .getUsage()
        .then((u) => setUsage(u))
        .catch(() => {});

      setActiveRoomId((prev) => {
        // Never kick the user out of an already-selected thread during background workspace refreshes
        if (prev) return prev;
        const linkedRoom = parseRoomFromUrl(window.location.href);
        if (linkedRoom && roomsRes.rooms.some((r) => r.id === linkedRoom)) return linkedRoom;
        try {
          const savedRoom = window.localStorage.getItem(ACTIVE_ROOM_STORAGE_KEY);
          if (savedRoom && roomsRes.rooms.some((r) => r.id === savedRoom)) return savedRoom;
        } catch {
          // ignore storage errors
        }
        const hq = roomsRes.rooms.find((r) => r.id === 'room_hq');
        return hq?.id ?? roomsRes.rooms[0]?.id ?? null;
      });
    } catch {
      setServerOffline(true);
      setHealth(null);
    }
  }, []);

  // Load Skills & MCP workspace metadata for the selected bot
  useEffect(() => {
    if (authState !== 'ready' || !selectedBot) {
      setWorkspaceMeta(null);
      return;
    }
    let active = true;
    void api
      .getBotWorkspace(selectedBot.id)
      .then((meta) => {
        if (active) setWorkspaceMeta(meta);
      })
      .catch(() => {
        if (active) setWorkspaceMeta(null);
      });
    return () => {
      active = false;
    };
  }, [authState, selectedBot?.id, selectedBot?.updatedAt]);

  const checkBootAuth = useCallback(async () => {
    setRecheckingConnection(true);
    try {
      const res = await api.getAuthStatus();
      setServerOffline(false);
      setCurrentUser(res.user);
      if (res.needsSetup) {
        setAuthState('setup');
      } else if (res.authRequired && !res.authenticated) {
        setAuthState('locked');
      } else {
        setAuthState('ready');
      }
    } catch {
      setServerOffline(true);
      setAuthState('offline');
    } finally {
      setRecheckingConnection(false);
    }
  }, []);

  // Auth boot check (First-User Setup -> Locked Sign-In)
  useEffect(() => {
    void checkBootAuth();
  }, [checkBootAuth]);

  // Load workspace + idle-safe health polling (prevents false-alarm offline banners after tab sleep)
  useEffect(() => {
    if (authState !== 'ready') return;
    void loadWorkspace();

    const pollHealth = () => {
      if (document.hidden) return;
      void api
        .getHealth()
        .then((h) => {
          consecutiveHealthFailuresRef.current = 0;
          setServerOffline((wasOffline) => {
            if (wasOffline) {
              void loadWorkspace();
              const openId = activeRoomIdRef.current;
              if (openId) {
                void refreshRoomMessages(openId).catch(() => {});
                void api
                  .listRoomJobs(openId, true)
                  .then((res) => {
                    if (activeRoomIdRef.current === openId) {
                      setRoomJobs(res.jobs);
                    }
                  })
                  .catch(() => {});
              }
            }
            return false;
          });
          setHealth((prev) => {
            if (
              prev &&
              prev.status === h.status &&
              prev.agentRuntime === h.agentRuntime &&
              prev.agentAvailable === h.agentAvailable &&
              prev.runtimeVersion === h.runtimeVersion &&
              prev.providersConnected === h.providersConnected &&
              prev.providersTotal === h.providersTotal &&
              JSON.stringify(prev.providers) === JSON.stringify(h.providers) &&
              prev.authRequired === h.authRequired &&
              JSON.stringify(prev.activeRuns) === JSON.stringify(h.activeRuns)
            ) {
              return prev;
            }
            return h;
          });
          setActiveRuns((prev) =>
            JSON.stringify(prev) === JSON.stringify(h.activeRuns) ? prev : h.activeRuns
          );
          void api
            .getRooms()
            .then((res) => {
              const openId = activeRoomIdRef.current;
              const nextRooms = res.rooms.map((room) =>
                room.id === openId ? { ...room, unreadCount: 0 } : room
              );
              setRooms((prev) =>
                JSON.stringify(prev) === JSON.stringify(nextRooms) ? prev : nextRooms
              );
            })
            .catch(() => {});

          // Self-heal UI if any message bubble is stuck in queued/streaming after SSE drop or server restart
          const roomId = activeRoomIdRef.current;
          if (roomId) {
            const activeRunIds = new Set(h.activeRuns.map((r) => r.runId));
            const nowMs = Date.now();
            const hasStaleLiveBubble = messagesRef.current.some((m) => {
              if (m.roomId !== roomId) return false;
              if (m.status !== 'queued' && m.status !== 'streaming') return false;
              if (m.runId && activeRunIds.has(m.runId)) return false;
              const ageMs = nowMs - Date.parse(m.createdAt);
              return Number.isFinite(ageMs) && ageMs > 5000;
            });
            if (hasStaleLiveBubble) {
              void refreshRoomMessages(roomId).catch(() => {});
            }
          }
        })
        .catch(() => {
          if (document.hidden) return;
          consecutiveHealthFailuresRef.current += 1;
          if (consecutiveHealthFailuresRef.current >= 3) {
            setServerOffline(true);
            setHealth(null);
          }
        });
    };

    const interval = setInterval(pollHealth, 5000);
    const onResume = () => {
      if (!document.hidden) {
        consecutiveHealthFailuresRef.current = 0;
        pollHealth();
      }
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('online', onResume);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [authState, loadWorkspace]);

  const updateRoomMessages = useCallback(
    (roomId: string, updater: (prev: Message[]) => Message[]) => {
      setMessagesByRoom((prev) => {
        const existing = prev[roomId] ?? {
          items: [],
          hasMore: false,
          nextCursor: null,
          loaded: false,
          loadingMore: false,
        };
        const nextItems = updater(existing.items);
        if (nextItems === existing.items && prev[roomId]) return prev;
        return {
          ...prev,
          [roomId]: {
            ...existing,
            items: nextItems,
          },
        };
      });
    },
    []
  );

  const applyLatestRoomPage = useCallback(
    (
      roomId: string,
      page: { messages: Message[]; hasMore?: boolean; nextCursor?: string | null }
    ) => {
      setMessagesByRoom((prev) => {
        const existing = prev[roomId];
        const latestIds = new Set(page.messages.map((m) => m.id));
        const oldestLatestAt = page.messages[0]?.createdAt ?? null;
        const preservedOlder =
          existing?.loaded && oldestLatestAt
            ? existing.items.filter(
                (m) => m.roomId === roomId && !latestIds.has(m.id) && m.createdAt < oldestLatestAt
              )
            : [];
        const merged =
          preservedOlder.length > 0
            ? [...preservedOlder, ...page.messages].sort((a, b) =>
                a.createdAt.localeCompare(b.createdAt)
              )
            : page.messages;
        const nextHasMore =
          preservedOlder.length > 0 ? existing!.hasMore : Boolean(page.hasMore);
        const nextCursor =
          preservedOlder.length > 0
            ? existing!.nextCursor
            : page.nextCursor ?? (nextHasMore ? merged[0]?.id ?? null : null);
        return {
          ...prev,
          [roomId]: {
            items: merged,
            hasMore: nextHasMore,
            nextCursor,
            loaded: true,
            loadingMore: existing?.loadingMore ?? false,
          },
        };
      });
    },
    []
  );

  const refreshRoomMessages = useCallback(
    async (roomId: string, opts?: { signal?: AbortSignal }) => {
      const nextSeq = (roomFetchSeqRef.current.get(roomId) ?? 0) + 1;
      roomFetchSeqRef.current.set(roomId, nextSeq);
      try {
        const res = await api.getRoomMessages(roomId, {
          limit: ROOM_PAGE_LIMIT,
          signal: opts?.signal,
        });
        if (opts?.signal?.aborted) return;
        if (roomFetchSeqRef.current.get(roomId) !== nextSeq) return;
        applyLatestRoomPage(roomId, res);
        setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, ...res.room } : r)));
        if (activeRoomIdRef.current === roomId && res.room.defaultBotId) {
          setSelectedBotId(res.room.defaultBotId);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        throw err;
      }
    },
    [applyLatestRoomPage]
  );

  const handleLoadMoreMessages = useCallback(async () => {
    const roomId = activeRoomIdRef.current;
    if (!roomId) return;
    const bucket = messagesByRoomRef.current[roomId];
    if (!bucket || !bucket.loaded || !bucket.hasMore || !bucket.nextCursor || bucket.loadingMore) {
      return;
    }

    const cursor = bucket.nextCursor;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;

    setMessagesByRoom((prev) => {
      const curr = prev[roomId];
      if (!curr) return prev;
      return { ...prev, [roomId]: { ...curr, loadingMore: true } };
    });

    try {
      const res = await api.getRoomMessages(roomId, {
        limit: ROOM_PAGE_LIMIT,
        before: cursor,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setMessagesByRoom((prev) => {
        const curr = prev[roomId];
        if (!curr) return prev;
        const existingIds = new Set(curr.items.map((m) => m.id));
        const older = res.messages.filter((m) => m.roomId === roomId && !existingIds.has(m.id));
        const combined = [...older, ...curr.items].sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt)
        );
        return {
          ...prev,
          [roomId]: {
            ...curr,
            items: combined,
            hasMore: Boolean(res.hasMore),
            nextCursor: res.nextCursor ?? (res.hasMore ? combined[0]?.id ?? null : null),
            loadingMore: false,
          },
        };
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setMessagesByRoom((prev) => {
        const curr = prev[roomId];
        if (!curr) return prev;
        return { ...prev, [roomId]: { ...curr, loadingMore: false } };
      });
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
      }
    }
  }, []);

  const applySseEvent = useCallback((event: TaktSseEvent) => {
    switch (event.type) {
      case 'message.created': {
        const preview = event.message.contentMd.replace(/\s+/g, ' ').trim().slice(0, 90);
        const viewing = event.roomId === activeRoomIdRef.current;
        setRooms((prev) =>
          prev.map((room) => {
            if (room.id !== event.roomId) return room;
            const nextParticipants =
              event.message.botId && !room.participantBotIds.includes(event.message.botId)
                ? [...room.participantBotIds, event.message.botId]
                : room.participantBotIds;
            return {
              ...room,
              participantBotIds: nextParticipants,
              lastMessageAt: event.message.createdAt,
              lastMessagePreview: preview || room.lastMessagePreview,
              updatedAt: event.message.createdAt,
              unreadCount: viewing ? 0 : room.unreadCount,
            };
          })
        );
        if (viewing && event.message.senderType === 'bot') {
          void api.markRoomRead(event.roomId).catch(() => {});
        }
        updateRoomMessages(event.roomId, (prev) => {
          if (prev.some((m) => m.id === event.message.id)) return prev;
          return [...prev, event.message].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        });
        break;
      }

      case 'message.updated': {
        if (event.message.memoryMutations && event.message.memoryMutations.length > 0) {
          setMemoryRefreshTick((n) => n + 1);
        }
        updateRoomMessages(event.roomId, (prev) =>
          prev
            .map((m) => (m.id === event.message.id ? { ...m, ...event.message } : m))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        );
        break;
      }

      case 'run.queued': {
        setActiveRuns((prev) =>
          prev.some((r) => r.runId === event.runId)
            ? prev
            : [
                ...prev,
                {
                  runId: event.runId,
                  roomId: event.roomId,
                  botId: event.botId,
                  messageId: event.messageId,
                  pid: null,
                  status: 'queued',
                  startedAt: event.timestamp,
                },
              ]
        );
        break;
      }

      case 'run.init': {
        setActiveRuns((prev) => {
          const exists = prev.some((r) => r.runId === event.runId);
          const nextItem: ActiveRunInfo = {
            runId: event.runId,
            roomId: event.roomId,
            botId: event.botId,
            messageId: event.messageId,
            pid: event.pid,
            status: 'running',
            startedAt: event.timestamp,
          };
          return exists
            ? prev.map((r) => (r.runId === event.runId ? nextItem : r))
            : [...prev, nextItem];
        });

        updateRoomMessages(event.roomId, (prev) =>
          prev.map((m) => (m.id === event.messageId ? { ...m, status: 'streaming' } : m))
        );

        if (event.conversationId) {
          setRooms((prev) =>
            prev.map((room) => {
              if (room.id !== event.roomId) return room;
              const existing = room.sessions ?? [];
              const hasBot = existing.some((s) => s.botId === event.botId);
              const nextSessions = hasBot
                ? existing.map((s) =>
                    s.botId === event.botId
                      ? {
                          ...s,
                          conversationId: event.conversationId,
                          lastActiveAt: event.timestamp,
                        }
                      : s
                  )
                : [
                    ...existing,
                    {
                      roomId: event.roomId,
                      botId: event.botId,
                      conversationId: event.conversationId,
                      lastActiveAt: event.timestamp,
                    },
                  ];
              return { ...room, sessions: nextSessions };
            })
          );
        }
        break;
      }

      case 'message.delta': {
        updateRoomMessages(event.roomId, (prev) =>
          prev.map((m) => {
            if (m.id !== event.messageId) return m;
            const segId = `text_${event.stepIndex ?? 0}`;
            const existingIdx = m.segments.findIndex(
              (s) => s.kind === 'text' && s.id === segId
            );
            const nextSegments =
              existingIdx !== -1
                ? m.segments.map((s, idx) =>
                    idx === existingIdx && s.kind === 'text'
                      ? { ...s, contentMd: s.contentMd + event.delta }
                      : s
                  )
                : [
                    ...m.segments,
                    {
                      id: segId,
                      kind: 'text' as const,
                      stepIndex: event.stepIndex ?? 0,
                      contentMd: event.delta,
                    },
                  ];
            const needsBreak =
              existingIdx === -1 &&
              m.contentMd.trim().length > 0 &&
              !m.contentMd.endsWith('\n\n');
            return {
              ...m,
              status: 'streaming',
              contentMd: m.contentMd + (needsBreak ? '\n\n' : '') + event.delta,
              segments: nextSegments,
            };
          })
        );
        break;
      }

      case 'thought.delta': {
        updateRoomMessages(event.roomId, (prev) =>
          prev.map((m) =>
            m.id === event.messageId
              ? { ...m, thoughts: (m.thoughts ?? '') + event.delta }
              : m
          )
        );
        break;
      }

      case 'tool.start':
      case 'tool.end': {
        updateRoomMessages(event.roomId, (prev) =>
          prev.map((m) => {
            if (m.id !== event.messageId) return m;
            const exists = m.traces.some((t) => t.id === event.trace.id);
            const nextTraces = exists
              ? m.traces.map((t) => (t.id === event.trace.id ? event.trace : t))
              : [...m.traces, event.trace];
            const toolSegId = `tool_${event.trace.id}`;
            const nextSegments = m.segments.some((s) => s.id === toolSegId)
              ? m.segments
              : [
                  ...m.segments,
                  { id: toolSegId, kind: 'tool' as const, traceId: event.trace.id },
                ];
            return { ...m, status: 'streaming', traces: nextTraces, segments: nextSegments };
          })
        );
        break;
      }

      case 'run.done': {
        const preview = event.contentMd.replace(/\s+/g, ' ').trim().slice(0, 120);
        const viewing = event.roomId === activeRoomIdRef.current;
        setActiveRuns((prev) => prev.filter((r) => r.runId !== event.runId));
        setRooms((prev) =>
          prev.map((room) => {
            if (room.id !== event.roomId) return room;
            return {
              ...room,
              lastMessageAt: event.status === 'canceled' ? room.lastMessageAt : event.timestamp,
              lastMessagePreview: preview || room.lastMessagePreview,
              updatedAt: event.timestamp,
              unreadCount: viewing
                ? 0
                : event.status === 'canceled'
                  ? room.unreadCount ?? 0
                  : (room.unreadCount ?? 0) + 1,
            };
          })
        );
        if (viewing && event.status !== 'canceled') {
          void api.markRoomRead(event.roomId).catch(() => {});
        }
        updateRoomMessages(event.roomId, (prev) =>
          prev.map((m) =>
            m.id === event.messageId
              ? {
                  ...m,
                  contentMd: event.contentMd || m.contentMd,
                  usage: event.usage ?? m.usage,
                  durationSeconds: event.durationSeconds ?? m.durationSeconds,
                  status: event.status,
                  completedAt: event.status === 'canceled' ? null : event.timestamp,
                }
              : m
          )
        );
        // Refresh bots, rooms, and plugins in case @chief recruited a bot or installed skills/plugins
        void loadWorkspace();
        break;
      }

      case 'run.error': {
        const viewing = event.roomId === activeRoomIdRef.current;
        setActiveRuns((prev) => prev.filter((r) => r.runId !== event.runId));
        setRooms((prev) =>
          prev.map((room) => {
            if (room.id !== event.roomId) return room;
            return {
              ...room,
              lastMessageAt: event.timestamp,
              updatedAt: event.timestamp,
              unreadCount: viewing ? 0 : (room.unreadCount ?? 0) + 1,
            };
          })
        );
        if (viewing) {
          void api.markRoomRead(event.roomId).catch(() => {});
        }
        updateRoomMessages(event.roomId, (prev) =>
          prev.map((m) =>
            m.id === event.messageId
              ? {
                  ...m,
                  status: 'error',
                  errorMessage: event.error,
                  completedAt: event.timestamp,
                }
              : m
          )
        );
        break;
      }

      case 'secret.request.created':
      case 'secret.request.resolved': {
        upsertSecretRequest(event.request);
        break;
      }

      case 'mcp.auth.created':
      case 'mcp.auth.resolved': {
        upsertMcpAuthRequest(event.request);
        break;
      }

      case 'job.updated': {
        if (event.job.status === 'running') {
          requestNotificationPermissionIfNeeded();
        } else if (event.job.status === 'completed' || event.job.status === 'failed') {
          notifyBackgroundCompletion(
            event.job.status === 'completed'
              ? `Completed: ${event.job.label}`
              : `Failed: ${event.job.label}`,
            event.job.status === 'completed'
              ? 'Background job completed. The bot is posting its report in Takt.'
              : 'Background job failed. Check the error report in Takt.'
          );
        }
        if (event.roomId === activeRoomIdRef.current) {
          setRoomJobs((prev) => {
            const exists = prev.some((j) => j.id === event.job.id);
            if (!exists) return [event.job, ...prev];
            return prev.map((j) => (j.id === event.job.id ? event.job : j));
          });
        }
        break;
      }

      case 'room.cleared': {
        setMessagesByRoom((prev) => {
          const existing = prev[event.roomId];
          const kept = event.preserveMessageId && existing
            ? existing.items.filter((m) => m.id === event.preserveMessageId)
            : [];
          return {
            ...prev,
            [event.roomId]: {
              items: kept,
              hasMore: false,
              nextCursor: null,
              loaded: true,
              loadingMore: false,
            },
          };
        });
        setRooms((prev) =>
          prev.map((room) =>
            room.id === event.roomId
              ? {
                  ...room,
                  lastMessagePreview: null,
                  lastMessageAt: null,
                  unreadCount: 0,
                  sessions: [],
                  updatedAt: event.timestamp,
                }
              : room
          )
        );
        if (event.roomId === activeRoomIdRef.current) {
          setReplyToMessage(null);
        }
        break;
      }

      case 'room.deleted': {
        setMessagesByRoom((prev) => {
          if (!(event.roomId in prev)) return prev;
          const next = { ...prev };
          delete next[event.roomId];
          return next;
        });
        setRooms((prev) => {
          const remaining = prev.filter((r) => r.id !== event.roomId);
          if (activeRoomIdRef.current === event.roomId) {
            const fallback = remaining.find((r) => r.id === 'room_hq') ?? remaining[0] ?? null;
            setActiveRoomId(fallback?.id ?? null);
          }
          return remaining;
        });
        break;
      }
    }
  }, [loadWorkspace, upsertSecretRequest, upsertMcpAuthRequest, updateRoomMessages]);

  // Global lightweight SSE stream so non-active rooms bump to top & show unread badges instantaneously
  useEffect(() => {
    if (authState !== 'ready') return;
    const unsubscribeGlobal = subscribeWorkspaceEvents((event) => {
      if (event.type === 'secret.request.created' || event.type === 'secret.request.resolved') {
        upsertSecretRequest(event.request);
        return;
      }
      if (event.type === 'mcp.auth.created' || event.type === 'mcp.auth.resolved') {
        upsertMcpAuthRequest(event.request);
        return;
      }
      if (event.type === 'job.updated') {
        if (event.job.status === 'completed' || event.job.status === 'failed') {
          notifyBackgroundCompletion(
            event.job.status === 'completed'
              ? `Completed: ${event.job.label}`
              : `Failed: ${event.job.label}`,
            'Background job finished. Check the report in Takt.'
          );
        }
        if (event.roomId === activeRoomIdRef.current) {
          setRoomJobs((prev) => {
            const exists = prev.some((j) => j.id === event.job.id);
            if (!exists) return [event.job, ...prev];
            return prev.map((j) => (j.id === event.job.id ? event.job : j));
          });
        }
        return;
      }
      // Events for the active room are already handled by subscribeRoomEvents
      if ('roomId' in event && event.roomId === activeRoomIdRef.current) {
        return;
      }

      switch (event.type) {
        case 'message.updated':
          break;
        case 'tool.start': {
          setRemoteRoomSteps((prev) => ({
            ...prev,
            [event.roomId]: describeToolTraceActivity(event.trace),
          }));
          break;
        }
        case 'message.created': {
          const preview = event.message.contentMd.replace(/\s+/g, ' ').trim().slice(0, 120);
          setRooms((prev) =>
            prev.map((room) => {
              if (room.id !== event.roomId) return room;
              const nextParticipants =
                event.message.botId && !room.participantBotIds.includes(event.message.botId)
                  ? [...room.participantBotIds, event.message.botId]
                  : room.participantBotIds;
              return {
                ...room,
                participantBotIds: nextParticipants,
                lastMessageAt: event.message.completedAt ?? event.message.createdAt,
                lastMessagePreview: preview || room.lastMessagePreview,
                updatedAt: event.message.createdAt,
              };
            })
          );
          break;
        }
        case 'run.queued': {
          setActiveRuns((prev) =>
            prev.some((r) => r.runId === event.runId)
              ? prev
              : [
                  ...prev,
                  {
                    runId: event.runId,
                    roomId: event.roomId,
                    botId: event.botId,
                    messageId: event.messageId,
                    pid: null,
                    status: 'queued',
                    startedAt: event.timestamp,
                  },
                ]
          );
          break;
        }
        case 'run.init': {
          setActiveRuns((prev) => {
            const exists = prev.some((r) => r.runId === event.runId);
            const nextItem: ActiveRunInfo = {
              runId: event.runId,
              roomId: event.roomId,
              botId: event.botId,
              messageId: event.messageId,
              pid: event.pid,
              status: 'running',
              startedAt: event.timestamp,
            };
            return exists
              ? prev.map((r) => (r.runId === event.runId ? nextItem : r))
              : [...prev, nextItem];
          });
          break;
        }
        case 'run.done': {
          const preview = event.contentMd.replace(/\s+/g, ' ').trim().slice(0, 120);
          setActiveRuns((prev) => prev.filter((r) => r.runId !== event.runId));
          setRemoteRoomSteps((prev) => {
            if (!(event.roomId in prev)) return prev;
            const next = { ...prev };
            delete next[event.roomId];
            return next;
          });
          setRooms((prev) =>
            prev.map((room) => {
              if (room.id !== event.roomId) return room;
              return {
                ...room,
                lastMessageAt: event.status === 'canceled' ? room.lastMessageAt : event.timestamp,
                lastMessagePreview: preview || room.lastMessagePreview,
                updatedAt: event.timestamp,
                unreadCount:
                  event.status === 'canceled'
                    ? room.unreadCount ?? 0
                    : (room.unreadCount ?? 0) + 1,
              };
            })
          );
          break;
        }
        case 'run.error': {
          setActiveRuns((prev) => prev.filter((r) => r.runId !== event.runId));
          setRemoteRoomSteps((prev) => {
            if (!(event.roomId in prev)) return prev;
            const next = { ...prev };
            delete next[event.roomId];
            return next;
          });
          setRooms((prev) =>
            prev.map((room) => {
              if (room.id !== event.roomId) return room;
              return {
                ...room,
                lastMessageAt: event.timestamp,
                updatedAt: event.timestamp,
                unreadCount: (room.unreadCount ?? 0) + 1,
              };
            })
          );
          break;
        }
        case 'room.cleared': {
          setMessagesByRoom((prev) => {
            const existing = prev[event.roomId];
            const kept = event.preserveMessageId && existing
              ? existing.items.filter((m) => m.id === event.preserveMessageId)
              : [];
            return {
              ...prev,
              [event.roomId]: {
                items: kept,
                hasMore: false,
                nextCursor: null,
                loaded: true,
                loadingMore: false,
              },
            };
          });
          setRooms((prev) =>
            prev.map((room) =>
              room.id === event.roomId
                ? {
                    ...room,
                    lastMessagePreview: null,
                    lastMessageAt: null,
                    unreadCount: 0,
                    sessions: [],
                    updatedAt: event.timestamp,
                  }
                : room
            )
          );
          break;
        }
        case 'room.deleted': {
          setMessagesByRoom((prev) => {
            if (!(event.roomId in prev)) return prev;
            const next = { ...prev };
            delete next[event.roomId];
            return next;
          });
          setRooms((prev) => prev.filter((r) => r.id !== event.roomId));
          break;
        }
        case 'bot.deleted': {
          setBots((prev) => prev.filter((b) => b.id !== event.botId));
          setRooms((prev) =>
            prev.map((room) => ({
              ...room,
              participantBotIds: room.participantBotIds.filter((id) => id !== event.botId),
            }))
          );
          if (selectedBotId === event.botId) {
            setSelectedBotId('bot_chief');
          }
          break;
        }
      }
    });

    return () => {
      unsubscribeGlobal();
    };
  }, [authState, upsertSecretRequest, upsertMcpAuthRequest]);

  // Load room history AND open live Room SSE stream (handles bot-to-bot handoffs in real time)
  useEffect(() => {
    if (authState !== 'ready' || !activeRoomId) return;
    const controller = new AbortController();
    loadMoreAbortRef.current?.abort();
    loadMoreAbortRef.current = null;

    setRooms((prev) =>
      prev.map((room) => (room.id === activeRoomId ? { ...room, unreadCount: 0 } : room))
    );
    void api.markRoomRead(activeRoomId).catch(() => {});
    void refreshRoomMessages(activeRoomId, { signal: controller.signal }).catch(() => {});
    setRoomJobs([]);
    void api
      .listRoomJobs(activeRoomId, true)
      .then((res) => {
        if (!controller.signal.aborted && activeRoomIdRef.current === activeRoomId) {
          setRoomJobs(res.jobs);
        }
      })
      .catch(() => {});

    const unsubscribeRoom = subscribeRoomEvents(activeRoomId, applySseEvent);
    return () => {
      controller.abort();
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      unsubscribeRoom();
    };
  }, [authState, activeRoomId, refreshRoomMessages, applySseEvent]);

  // Global keyboard shortcuts (Cmd/Ctrl + K, Cmd/Ctrl + I, Cmd/Ctrl + B, Cmd/Ctrl + Shift + O)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setInspectorOpen((v) => !v);
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        if (activeRoom) void handleNewConversation(activeRoom);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      for (const close of activeStreamsRef.current.values()) {
        close();
      }
      activeStreamsRef.current.clear();
    };
  }, []);

  const handleSendMessage = async (content: string, attachmentIds?: string[]) => {
    if (!activeRoomId) return;
    const replyTargetId = replyToMessage?.id ?? null;
    setSending(true);
    try {
      const res = await api.sendMessage(activeRoomId, {
        content,
        replyToMessageId: replyTargetId,
        attachmentIds,
      });
      setReplyToMessage(null);

      const targetRoomId = activeRoomId;
      updateRoomMessages(targetRoomId, (prev) => {
        const next = [...prev];
        if (!next.some((m) => m.id === res.userMessage.id)) {
          next.push(res.userMessage);
        }
        for (const run of res.runs) {
          if (!next.some((m) => m.id === run.botMessage.id)) {
            next.push(run.botMessage);
          }
        }
        return next.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      });

      if (res.runs[0]) {
        setSelectedBotId(res.runs[0].botId);
      }

      void api.getRooms().then((r) => setRooms(r.rooms));

      // Per-run stream ensures replay of very early events if room SSE was still connecting
      for (const run of res.runs) {
        const unsub = subscribeRunStream(
          run.runId,
          (ev) => {
            // Room SSE already receives live deltas; avoid duplicating message.delta
            if (ev.type === 'message.delta' || ev.type === 'thought.delta') return;
            applySseEvent(ev);
          },
          () => {
            activeStreamsRef.current.delete(run.runId);
          }
        );
        activeStreamsRef.current.set(run.runId, unsub);
      }
    } finally {
      setSending(false);
    }
  };

  const handleCancelRun = useCallback(
    async (runId: string) => {
      await api.cancelRun(runId);
      const roomId = activeRoomIdRef.current;
      if (roomId) {
        void refreshRoomMessages(roomId);
      }
    },
    [refreshRoomMessages]
  );

  const handleSelectRoomFromStream = useCallback((id: string) => {
    setActiveRoomId(id);
    setReplyToMessage(null);
  }, []);

  const handleLoadMoreTrigger = useCallback(() => {
    void handleLoadMoreMessages();
  }, [handleLoadMoreMessages]);

  const handleSaveMessageToMemory = useCallback(
    (msg: Message) => {
      const h1 = /^#\s+(.+)$/m.exec(msg.contentMd);
      const firstLine = msg.contentMd
        .replace(/```[\s\S]*?```/g, '')
        .replace(/^\s*[-*+#>]+\s*/gm, '')
        .trim()
        .split(/\r?\n/)[0]
        ?.slice(0, 64);
      const suggestedTitle = (h1 ? h1[1].trim() : firstLine) || 'Saved Chat Note';
      setKnowledgeModal({
        open: true,
        draft: {
          title: suggestedTitle,
          contentMd: msg.contentMd.trim(),
          scope: activeRoom?.type === 'group' ? 'room' : 'bot',
          roomId: activeRoom?.id ?? null,
          botId: msg.botId ?? selectedBot?.id ?? null,
          pinned: msg.contentMd.trim().length <= 450,
          sourceMessageId: msg.id,
        },
      });
    },
    [activeRoom?.id, activeRoom?.type, selectedBot?.id]
  );

  const handleOpenMemoryEntry = useCallback((entryId: string) => {
    setKnowledgeModal({ open: true, entryId });
  }, []);

  const activeDelegations = useMemo(
    () =>
      messages
        .filter(
          (m) =>
            m.delegation?.kind === 'sent' &&
            Boolean(m.delegation.taskId && m.delegation.taskRoomId) &&
            (m.delegation.taskStatus === 'queued' || m.delegation.taskStatus === 'in_progress')
        )
        .map((m) => {
          const del = m.delegation!;
          const targetBot = botsById.get(del.targetBotId);
          const remoteRun = activeRuns.find((r) => r.roomId === del.taskRoomId);
          const liveStep = remoteRoomSteps[del.taskRoomId!];
          return {
            taskId: del.taskId!,
            taskRoomId: del.taskRoomId!,
            botHandle: targetBot?.handle ?? '@bot',
            label: liveStep || 'Working on delegated task in background...',
            startedAt: remoteRun?.startedAt ?? m.createdAt,
            runId: remoteRun?.runId ?? null,
          };
        }),
    [messages, botsById, activeRuns, remoteRoomSteps]
  );

  const handleToggleAutoRelay = async (room: Room) => {
    const res = await api.updateRoom(room.id, { autoRelay: !room.autoRelay });
    if (res.room) {
      setRooms((prev) => prev.map((r) => (r.id === room.id ? { ...r, ...res.room } : r)));
    }
  };

  const handleOpenBotDm = async (bot: Bot) => {
    setSelectedBotId(bot.id);
    const botThreads = rooms
      .filter((r) => r.type === 'direct' && r.defaultBotId === bot.id)
      .sort((a, b) => {
        const aMain = a.isMainThread ?? !a.parentRoomId;
        const bMain = b.isMainThread ?? !b.parentRoomId;
        if (aMain !== bMain) return aMain ? -1 : 1;
        return (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt);
      });
    if (botThreads.length > 0) {
      setActiveRoomId(botThreads[0].id);
      return;
    }
    const created = await api.createRoom({
      title: bot.handle,
      type: 'direct',
      defaultBotId: bot.id,
      participantBotIds: [bot.id],
    });
    if (created.room) {
      setRooms((prev) => [created.room, ...prev]);
      setActiveRoomId(created.room.id);
    }
  };

  const handleNewConversation = useCallback(async (baseRoom: Room) => {
    const rootId = baseRoom.parentRoomId ?? baseRoom.id;
    const created = await api.createRoom({
      title: 'New conversation',
      type: baseRoom.type,
      parentRoomId: rootId,
      defaultBotId: baseRoom.defaultBotId,
      participantBotIds: baseRoom.participantBotIds,
      autoRelay: baseRoom.autoRelay,
      maxRelayHops: baseRoom.maxRelayHops,
    });
    if (created.room) {
      setRooms((prev) => [created.room, ...prev]);
      setActiveRoomId(created.room.id);
      setReplyToMessage(null);
      setComposerFocusTick((n) => n + 1);
    }
  }, []);

  const handleRenameConversation = async (roomId: string, title: string) => {
    const res = await api.updateRoom(roomId, { title });
    if (res.room) {
      setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, ...res.room } : r)));
    }
  };

  const handleDeleteConversation = async (roomId: string) => {
    await api.deleteRoom(roomId);
    const remaining = rooms.filter((r) => r.id !== roomId && r.parentRoomId !== roomId);
    setRooms(remaining);
    if (activeRoomId === roomId || !remaining.some((r) => r.id === activeRoomId)) {
      const remainingThreads = threadRooms.filter((r) => r.id !== roomId && r.parentRoomId !== roomId);
      const fallback =
        remainingThreads[0] ??
        remaining.find((r) => r.id === 'room_hq') ??
        remaining[0] ??
        null;
      setActiveRoomId(fallback?.id ?? null);
    }
  };

  const handleSetMainConversation = async (roomId: string) => {
    await api.setMainRoom(roomId);
    const res = await api.getRooms();
    setRooms(res.rooms);
    setActiveRoomId(roomId);
  };

  const handleClearConversation = async (roomId: string) => {
    await api.clearRoom(roomId);
    setMessagesByRoom((prev) => ({
      ...prev,
      [roomId]: {
        items: [],
        hasMore: false,
        nextCursor: null,
        loaded: true,
        loadingMore: false,
      },
    }));
    if (activeRoomId === roomId) {
      setReplyToMessage(null);
    }
    const res = await api.getRooms();
    setRooms(res.rooms);
  };

  const handleCreateBot = async (input: CreateBotInput) => {
    const res = await api.createBot(input);
    await loadWorkspace();
    if (res.bot) {
      setSelectedBotId(res.bot.id);
    }
  };

  const handleUpdateBot = async (botId: string, patch: UpdateBotInput) => {
    const res = await api.updateBot(botId, patch);
    if (res.bot) {
      setBots((prev) => prev.map((b) => (b.id === botId ? res.bot : b)));
    }
  };

  const handleDeleteBot = async (botId: string) => {
    await api.deleteBot(botId);
    await loadWorkspace();
  };

  const handleCreateRoom = async (input: CreateRoomInput) => {
    const res = await api.createRoom(input);
    if (res.room) {
      setRooms((prev) => [res.room, ...prev]);
      setActiveRoomId(res.room.id);
    }
  };

  const handleResetSession = async (roomId: string, botId: string) => {
    await api.resetRoomSession(roomId, botId);
    await refreshRoomMessages(roomId);
  };

  const handleLogout = async () => {
    await api.logout();
    setCurrentUser(null);
    setAuthState('locked');
  };

  const handleRecheckConnection = async () => {
    setRecheckingConnection(true);
    try {
      await loadWorkspace();
    } finally {
      setRecheckingConnection(false);
    }
  };

  if (authState === 'checking') {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0A0A0A]">
        <span className="font-mono-tabular text-[12px] text-[#5C5C5C]">Connecting to Takt...</span>
      </div>
    );
  }

  if (authState === 'offline') {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#0A0A0A] px-4">
        <div className="w-full max-w-[440px] rounded-[16px] border border-[rgba(234,67,53,0.32)] bg-[#121212] p-6 text-center shadow-2xl">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[var(--accent-danger)]/35 bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]">
            <ServerCrash className="h-6 w-6" strokeWidth={1.6} />
          </div>
          <h1 className="mt-4 font-display text-[19px] font-semibold text-[var(--text-primary)]">
            Takt Server Offline
          </h1>
          <p className="mt-1.5 text-[13px] leading-[1.55] text-[var(--text-secondary)]">
            The web app cannot reach the Takt backend API. Make sure the server is running
            on this machine (port <code className="text-[var(--text-primary)]">3001</code>).
          </p>
          <div className="mt-4 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-code)] p-3 text-left font-mono-tabular text-[11.5px] text-[var(--text-primary)]">
            <div className="text-[var(--text-muted)]"># Start Takt server</div>
            <div className="mt-1">npm run build &amp;&amp; npm run start</div>
          </div>
          <button
            type="button"
            disabled={recheckingConnection}
            onClick={() => void checkBootAuth()}
            className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent-primary)] py-2.5 text-[13.5px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-4 w-4 ${recheckingConnection ? 'animate-spin' : ''}`}
              strokeWidth={1.7}
            />
            <span>{recheckingConnection ? 'Connecting...' : 'Try Reconnecting'}</span>
          </button>
        </div>
      </div>
    );
  }

  if (authState === 'setup' || authState === 'locked') {
    return (
      <AuthGate
        mode={authState === 'setup' ? 'setup' : 'login'}
        branding={branding}
        onSetup={async (input) => {
          const res = await api.setupOwner(input);
          setCurrentUser(res.user);
          setAuthState('ready');
          setConnectionModalOpen(true);
        }}
        onLogin={async (input) => {
          const res = await api.login(input);
          setCurrentUser(res.user);
          setAuthState('ready');
        }}
      />
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <LeftRail
        bots={bots}
        rooms={rooms}
        activeRoomId={activeRoomId}
        activeRuns={activeRuns}
        pendingSecretRoomIds={pendingSecretRoomIds}
        health={health}
        usage={usage}
        currentUser={currentUser}
        installedPluginsCount={0}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSelectRoom={(id) => {
          const target = rooms.find((r) => r.id === id);
          let nextId = id;
          if (target && !target.parentRoomId) {
            const familyMain =
              target.type === 'direct' && target.defaultBotId
                ? rooms.find(
                    (r) =>
                      r.type === 'direct' &&
                      r.defaultBotId === target.defaultBotId &&
                      r.isMainThread
                  )
                : rooms.find(
                    (r) => (r.id === target.id || r.parentRoomId === target.id) && r.isMainThread
                  );
            if (familyMain) nextId = familyMain.id;
          }
          setActiveRoomId(nextId);
          setReplyToMessage(null);
          setComposerFocusTick((n) => n + 1);
        }}
        onOpenBotDm={(bot) => {
          setReplyToMessage(null);
          void handleOpenBotDm(bot);
          setComposerFocusTick((n) => n + 1);
        }}
        onOpenNewBot={() => setBotModalState({ open: true, bot: null })}
        onOpenNewRoom={() => setRoomModalOpen(true)}
        onOpenExtensions={() => setExtensionsModal({ open: true, tab: 'plugins-mcp' })}
        onOpenKnowledge={() => setKnowledgeModal({ open: true })}
        onOpenSecrets={() => setSecretsModalOpen(true)}
        onOpenRoutines={() => setRoutinesModalOpen(true)}
        failedRoutineCount={failedRoutineCount}
        onOpenUsage={() => setUsageModalOpen(true)}
        onOpenConnection={() => setConnectionModalOpen(true)}
        branding={branding}
        onOpenBranding={() => setBrandingModalOpen(true)}
        updateStatus={updateStatus}
        onOpenUpdateModal={() => setUpdateModalOpen(true)}
        onLogout={() => void handleLogout()}
        onOpenCommandPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main
        onDragEnter={(e) => {
          if (!activeRoomId) return;
          const hasFiles = hasDraggedFiles(e.dataTransfer);
          if (!hasFiles) return;
          e.preventDefault();
          const next = onFileDragEnter(canvasDragStateRef.current, hasFiles);
          canvasDragStateRef.current = next;
          setCanvasDragOver(next.active);
        }}
        onDragOver={(e) => {
          if (!activeRoomId) return;
          const hasFiles = hasDraggedFiles(e.dataTransfer);
          if (!hasFiles) return;
          e.preventDefault();
          const next = onFileDragOver(canvasDragStateRef.current, hasFiles);
          canvasDragStateRef.current = next;
          setCanvasDragOver(next.active);
        }}
        onDragLeave={(e) => {
          const related = e.relatedTarget as Node | null;
          const leftContainer = Boolean(related && !e.currentTarget.contains(related));
          const next = onFileDragLeave(canvasDragStateRef.current, leftContainer);
          canvasDragStateRef.current = next;
          setCanvasDragOver(next.active);
        }}
        onDrop={(e) => {
          clearCanvasDrag();
          if (!activeRoomId) return;
          const files = Array.from(e.dataTransfer?.files ?? []);
          if (files.length > 0) {
            e.preventDefault();
            setDroppedFiles(files);
          }
        }}
        className="relative flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]"
      >
        {canvasDragOver && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-[20px] border-2 border-dashed border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] backdrop-blur-[2px]">
            <div className="rounded-full border border-[var(--accent-primary-border)] bg-[var(--bg-panel)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--accent-primary)] shadow-2xl">
              Drop files or images here to attach
            </div>
          </div>
        )}
        <CanvasHeader
          room={activeRoom}
          threadRooms={threadRooms}
          activeRuns={activeRuns}
          botsById={botsById}
          selectedBot={selectedBot}
          inspectorOpen={inspectorOpen}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onToggleAutoRelay={(room) => void handleToggleAutoRelay(room)}
          onSelectRoom={(id) => {
            setActiveRoomId(id);
            setReplyToMessage(null);
            setComposerFocusTick((n) => n + 1);
          }}
          onNewConversation={(room) => void handleNewConversation(room)}
          onRenameConversation={handleRenameConversation}
          onDeleteConversation={handleDeleteConversation}
          onSetMainConversation={handleSetMainConversation}
          onClearConversation={handleClearConversation}
          onEditBot={(bot) => setBotModalState({ open: true, bot })}
          onOpenKnowledge={() => setKnowledgeModal({ open: true })}
        />

        <ConnectionWarningBanner
          health={health}
          serverOffline={serverOffline}
          rechecking={recheckingConnection}
          onRecheck={() => void handleRecheckConnection()}
          onOpenConnection={() => setConnectionModalOpen(true)}
        />

        <MessageStream
          room={activeRoom}
          messages={messages}
          loadingHistory={roomHistoryLoading}
          hasMore={roomHasMore}
          loadingMore={roomLoadingMore}
          onLoadMore={handleLoadMoreTrigger}
          secretRequests={roomSecretRequests}
          mcpAuthRequests={roomMcpAuthRequests}
          activeDelegations={activeDelegations}
          botsById={botsById}
          onSelectBot={handleSelectBotFromStream}
          onSelectRoom={handleSelectRoomFromStream}
          onCancelRun={handleCancelRun}
          onQuickPrompt={handleQuickPrompt}
          onOpenFile={handleOpenFileViewer}
          onReplyMessage={handleReplyFromStream}
          onSaveMessageToMemory={handleSaveMessageToMemory}
          onOpenMemoryEntry={handleOpenMemoryEntry}
          onSubmitSecretRequest={handleSubmitSecretRequest}
          onSkipSecretRequest={handleSkipSecretRequest}
          onUpdateMcpAuthRequest={upsertMcpAuthRequest}
          onSkipMcpAuthRequest={handleSkipMcpAuthRequest}
          onOpenUsage={() => setUsageModalOpen(true)}
          onOpenProviders={() => setConnectionModalOpen(true)}
        />

        <ActiveJobsBar
          jobs={roomJobs}
          botsById={botsById}
          onCancelJob={(jobId) => {
            void api.cancelJob(jobId).catch(() => {});
          }}
        />

        <ComposerDock
          room={activeRoom}
          bots={bots}
          activeBot={selectedBot}
          agentRuntime="pi"
          models={piModels}
          piModels={piModels}
          roomActiveRuns={roomActiveRuns}
          sending={sending}
          replyTo={
            replyToMessage
              ? {
                  message: replyToMessage,
                  bot: replyToMessage.botId ? botsById.get(replyToMessage.botId) : undefined,
                }
              : null
          }
          onCancelReply={() => setReplyToMessage(null)}
          focusTrigger={composerFocusTick}
          disableAutoFocus={
            paletteOpen ||
            botModalState.open ||
            usageModalOpen ||
            connectionModalOpen ||
            brandingModalOpen ||
            secretsModalOpen ||
            knowledgeModal.open ||
            routinesModalOpen ||
            extensionsModal.open ||
            roomModalOpen ||
            hasPendingRoomSecret ||
            Boolean(fileViewer)
          }
          onSend={(content, attachmentIds) => void handleSendMessage(content, attachmentIds)}
          onUploadFiles={async (files) => {
            clearCanvasDrag();
            if (!activeRoomId) return [];
            const res = await api.uploadRoomAttachments(activeRoomId, files);
            return res.attachments;
          }}
          onDropHandled={clearCanvasDrag}
          onCancelRun={(runId) => void handleCancelRun(runId)}
          onSelectModel={(botId, model) => handleUpdateBot(botId, { model })}
          onSelectPiModel={(botId, model) => handleUpdateBot(botId, {
            model: model ? `${model.providerId}/${model.id}` : null,
            providerId: model?.providerId ?? null,
            modelId: model?.id ?? null,
          })}
          onOpenProviders={() => setConnectionModalOpen(true)}
          onOpenExtensions={() => setExtensionsModal({ open: true, tab: 'plugins-mcp' })}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          externalDraft={externalDraft}
          onClearExternalDraft={() => setExternalDraft(null)}
          droppedFiles={droppedFiles}
          onClearDroppedFiles={() => setDroppedFiles(null)}
          onComposerOverlay={onComposerOverlay}
          closeMentionTick={historyTicks.closeMention}
          openMentionTick={historyTicks.openMention}
          closeModelTick={historyTicks.closeModel}
          openModelTick={historyTicks.openModel}
          closeActionsTick={historyTicks.closeActions}
          openActionsTick={historyTicks.openActions}
        />
      </main>

      <Sheet
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        side="right"
        widthClass="w-[360px] max-w-[92vw]"
        ariaLabel="Bot profile"
      >
        <RightInspector
          bot={selectedBot}
          room={activeRoom}
          workspaceMeta={workspaceMeta}
          agentRuntime="pi"
          models={piModels}
          piModels={piModels}
          providerStatus={
            health?.agentRuntime === 'pi'
              ? { connected: health.providersConnected, total: health.providersTotal }
              : undefined
          }
          usage={usage}
          activeRuns={activeRuns}
          memoryRefreshTick={memoryRefreshTick}
          onCloseMobile={() => setInspectorOpen(false)}
          onEditBot={(bot) => setBotModalState({ open: true, bot })}
          onOpenExtensions={(tab) => setExtensionsModal({ open: true, tab })}
          onOpenProviders={() => setConnectionModalOpen(true)}
          onOpenKnowledge={(opts) => {
            if (opts?.entryId) {
              setKnowledgeModal({ open: true, entryId: opts.entryId });
            } else if (opts?.createNew) {
              setKnowledgeModal({
                open: true,
                draft: {
                  scope: activeRoom?.type === 'group' ? 'room' : 'bot',
                  roomId: activeRoom?.id ?? null,
                  botId: selectedBot?.id ?? null,
                  pinned: true,
                },
              });
            } else {
              setKnowledgeModal({ open: true });
            }
          }}
          onOpenUsage={() => setUsageModalOpen(true)}
          onOpenRoutines={() => setRoutinesModalOpen(true)}
          onOpenFile={(botId, filePath, label) => setFileViewer({ botId, filePath, label })}
          onQuickUpdateBot={handleUpdateBot}
          onResetSession={handleResetSession}
          onCancelRun={(runId) => void handleCancelRun(runId)}
        />
      </Sheet>

      <AnimatePresence>
        {paletteOpen && (
          <CommandPalette
            bots={bots}
            rooms={rooms}
            activeRuns={activeRuns}
            onClose={() => setPaletteOpen(false)}
            onSelectRoom={(id) => setActiveRoomId(id)}
            onOpenBotDm={(bot) => void handleOpenBotDm(bot)}
            onOpenNewBot={() => setBotModalState({ open: true, bot: null })}
            onOpenNewRoom={() => setRoomModalOpen(true)}
            onOpenPlugins={() => setExtensionsModal({ open: true, tab: 'plugins-mcp' })}
            onOpenKnowledge={(entryId) =>
              setKnowledgeModal({ open: true, entryId: entryId ?? null })
            }
            onOpenSecrets={() => setSecretsModalOpen(true)}
            onOpenUsage={() => setUsageModalOpen(true)}
            onOpenConnection={() => setConnectionModalOpen(true)}
            onOpenBranding={() => setBrandingModalOpen(true)}
            onToggleInspector={() => setInspectorOpen((v) => !v)}
            onCancelRun={(runId) => void handleCancelRun(runId)}
          />
        )}

        {settingsOpen && (
          <SettingsModal
            currentUser={currentUser}
            branding={branding}
            health={health}
            onClose={() => setSettingsOpen(false)}
            onOpenRoutines={() => setRoutinesModalOpen(true)}
            onOpenExtensions={() => setExtensionsModal({ open: true, tab: 'plugins-mcp' })}
            onOpenSecrets={() => setSecretsModalOpen(true)}
            onOpenProviders={() => setConnectionModalOpen(true)}
            onOpenUsage={() => setUsageModalOpen(true)}
            onOpenBranding={() => setBrandingModalOpen(true)}
            onLogout={() => {
              setSettingsOpen(false);
              void handleLogout();
            }}
            onLockNow={() => {
              setSettingsOpen(false);
              try {
                window.sessionStorage.removeItem('takt.unlocked');
              } catch {
                // ignore storage errors
              }
              setAppLocked(true);
            }}
          />
        )}

        {botModalState.open && (
          <BotModal
            bot={botModalState.bot}
            agentRuntime="pi"
            models={piModels}
            piModels={piModels}
            onOpenProviders={() => setConnectionModalOpen(true)}
            onClose={() => setBotModalState({ open: false, bot: null })}
            onCreate={handleCreateBot}
            onUpdate={handleUpdateBot}
            onDelete={handleDeleteBot}
          />
        )}

        {usageModalOpen && (
          <UsageModal
            usage={usage}
            onClose={() => setUsageModalOpen(false)}
            onUsageChange={(next) => setUsage(next)}
          />
        )}

        {connectionModalOpen && (
          <ProviderConnectionsModal
            onClose={() => setConnectionModalOpen(false)}
            onProvidersChanged={() => void refreshPiModels(true)}
          />
        )}


        {updateModalOpen && updateStatus && (
          <UpdateModal
            status={updateStatus}
            refreshing={refreshingUpdate}
            onRefresh={() => void checkForUpdates(true)}
            onClose={() => setUpdateModalOpen(false)}
          />
        )}

        {brandingModalOpen && (
          <BrandingModal
            branding={branding}
            onClose={() => setBrandingModalOpen(false)}
            onUpdated={(next) => setBranding(next)}
          />
        )}

        {secretsModalOpen && (
          <SecretsModal bots={bots} onClose={() => setSecretsModalOpen(false)} />
        )}

        {knowledgeModal.open && (
          <KnowledgeModal
            bots={bots}
            rooms={rooms}
            activeRoom={activeRoom}
            activeBot={selectedBot}
            initialEntryId={knowledgeModal.entryId}
            initialDraft={knowledgeModal.draft}
            onChanged={() => setMemoryRefreshTick((n) => n + 1)}
            onClose={() => setKnowledgeModal({ open: false })}
          />
        )}

        {routinesModalOpen && (
          <RoutinesModal
            bots={bots}
            rooms={rooms}
            onFailedCountChange={setFailedRoutineCount}
            onClose={() => setRoutinesModalOpen(false)}
          />
        )}

        {fileViewer && (
          <FileViewerModal
            botId={fileViewer.botId}
            filePath={fileViewer.filePath}
            label={fileViewer.label}
            onClose={() => setFileViewer(null)}
            onOpenFile={(botId, filePath, label) => setFileViewer({ botId, filePath, label })}
          />
        )}

        {extensionsModal.open && (
          <ExtensionsModal
            bots={bots}
            initialBotId={selectedBot?.id ?? bots[0]?.id ?? null}
            initialTab={extensionsModal.tab}
            runtimeAvailable={health?.agentAvailable ?? true}
            providersConnected={health?.providersConnected ?? 0}
            providersTotal={health?.providersTotal ?? 0}
            onOpenProviders={() => {
              setExtensionsModal({ open: false, tab: 'plugins-mcp' });
              setConnectionModalOpen(true);
            }}
            onClose={() => setExtensionsModal({ open: false, tab: 'plugins-mcp' })}
            onBotWorkspaceUpdated={(botId, next) => {
              if (botId === selectedBot?.id) {
                setWorkspaceMeta(next);
              }
            }}
          />
        )}

        {roomModalOpen && (
          <RoomModal
            bots={bots}
            onClose={() => setRoomModalOpen(false)}
            onCreate={handleCreateRoom}
          />
        )}
      </AnimatePresence>

      {appLocked && (
        <AppLockScreen
          branding={branding}
          onUnlock={() => {
            try {
              window.sessionStorage.setItem('takt.unlocked', '1');
            } catch {
              // ignore storage errors
            }
            setAppLocked(false);
          }}
        />
      )}
    </div>
  );
}
