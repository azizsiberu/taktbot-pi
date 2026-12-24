import type { ToolTraceItem } from '@takt/shared';

function cleanUploadedFilename(rawName: string): string {
  // Strip `att_12345678-1-` staging prefix if present
  const stripped = rawName.replace(/^att_[a-zA-Z0-9_-]+?-(\d+-)?/, '');
  if (stripped.length > 38) {
    const extMatch = /(\.[a-zA-Z0-9]{1,6})$/.exec(stripped);
    const ext = extMatch ? extMatch[1] : '';
    return `file${ext}`;
  }
  return stripped || rawName;
}

function shortenTargetPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim();
  if (!normalized) return 'file';

  // Detect internal lazy MCP schema reads like `.../mcp/takt-tasks/takt_delegate_task.json`
  const mcpSchemaMatch = /\/mcp\/[^/]+\/([^/]+)\.json$/i.exec(normalized);
  if (mcpSchemaMatch) {
    return `${mcpSchemaMatch[1]} tool schema`;
  }

  const parts = normalized.split('/').filter(Boolean);
  const base = cleanUploadedFilename(parts[parts.length - 1] ?? normalized);
  const parent = parts.length >= 2 ? parts[parts.length - 2] : '';

  if (parent && parent !== 'uploads' && parent !== 'workspace' && parent.length <= 24) {
    return `${parent}/${base}`;
  }
  return base;
}

export function describeToolTraceActivity(trace: ToolTraceItem): string {
  const params = trace.parameters ?? {};
  const rawName = trace.toolName || 'tool';

  // 1. Direct focus / summary overrides from agent tools
  if (rawName === 'update_focus' && typeof params.focus === 'string' && params.focus.trim()) {
    return params.focus.trim();
  }
  if (typeof params.toolSummary === 'string' && params.toolSummary.trim()) {
    return params.toolSummary.trim();
  }

  // 2. Lazy-loaded MCP calls (`call_mcp_tool`) or direct MCP tool names
  const mcpToolName =
    rawName === 'call_mcp_tool' && typeof params.ToolName === 'string'
      ? params.ToolName
      : rawName;
  const mcpArgs =
    rawName === 'call_mcp_tool' &&
    params.Arguments &&
    typeof params.Arguments === 'object'
      ? (params.Arguments as Record<string, unknown>)
      : params;

  if (mcpToolName === 'takt_delegate_task') {
    const targetBot = typeof mcpArgs.bot === 'string' ? mcpArgs.bot.replace(/^@/, '') : 'specialist';
    return `Delegating task to @${targetBot}`;
  }
  if (mcpToolName === 'takt_list_bot_threads') {
    return 'Checking specialist project threads';
  }
  if (mcpToolName === 'takt_get_task' || mcpToolName === 'takt_steer_task') {
    return 'Checking delegated task status';
  }
  if (mcpToolName === 'takt_start_job') {
    const label = typeof mcpArgs.label === 'string' && mcpArgs.label.trim() ? mcpArgs.label.trim() : 'background job';
    return `Starting background job: ${label}`;
  }
  if (mcpToolName === 'takt_job_status' || mcpToolName === 'takt_list_jobs') {
    return 'Checking background job logs';
  }
  if (mcpToolName === 'takt_memory_search' || mcpToolName === 'takt_memory_list') {
    const q = typeof mcpArgs.query === 'string' && mcpArgs.query.trim() ? ` "${mcpArgs.query.trim().slice(0, 32)}"` : '';
    return `Searching Memory & Knowledge Base${q}`;
  }
  if (mcpToolName === 'takt_memory_read') {
    const slug = typeof mcpArgs.slug === 'string' ? mcpArgs.slug : 'note';
    return `Reading Memory note: ${slug}`;
  }
  if (mcpToolName === 'takt_memory_save') {
    const title = typeof mcpArgs.title === 'string' ? mcpArgs.title.slice(0, 36) : 'note';
    return `Saving to Memory: ${title}`;
  }
  if (mcpToolName === 'takt_create_bot' || mcpToolName === 'takt_update_bot') {
    return 'Configuring specialist bot';
  }
  if (mcpToolName === 'takt_install_skill' || mcpToolName === 'takt_install_plugin') {
    return 'Installing extension / skill';
  }
  if (mcpToolName === 'takt_delete_bot') {
    return 'Removing unused bot';
  }
  if (mcpToolName === 'takt_clear_room_history' || mcpToolName === 'takt_clear_all_chats') {
    return 'Clearing chat history';
  }
  if (mcpToolName === 'takt_delete_room') {
    return 'Deleting room or thread';
  }
  if (mcpToolName.startsWith('takt_shared_')) {
    return 'Accessing Shared Workspace';
  }

  // 3. Built-in file / search / command / web tools
  const pathParam =
    (typeof params.Path === 'string' && params.Path) ||
    (typeof params.TargetFile === 'string' && params.TargetFile) ||
    (typeof params.DirectoryPath === 'string' && params.DirectoryPath) ||
    (typeof params.SearchPath === 'string' && params.SearchPath) ||
    (typeof params.path === 'string' && params.path) ||
    '';

  if (rawName === 'read_file' || rawName === 'view_file' || rawName === 'view_file_outline') {
    if (pathParam.includes('/mcp/') || pathParam.includes('\\mcp\\')) {
      return `Preparing ${shortenTargetPath(pathParam)}`;
    }
    return `Reading ${shortenTargetPath(pathParam)}`;
  }

  if (rawName === 'list_dir' || rawName === 'find_by_name') {
    return pathParam ? `Inspecting folder ${shortenTargetPath(pathParam)}` : 'Inspecting workspace directory';
  }

  if (rawName === 'grep_search') {
    const query =
      (typeof params.Query === 'string' && params.Query) ||
      (typeof params.query === 'string' && params.query) ||
      '';
    const where = pathParam ? ` in ${shortenTargetPath(pathParam)}` : '';
    return query ? `Searching "${query.slice(0, 28)}"${where}` : `Searching code${where}`;
  }

  if (rawName === 'write_file' || rawName === 'create_file') {
    return `Writing ${shortenTargetPath(pathParam)}`;
  }

  if (rawName === 'edit_file' || rawName === 'replace_file_content' || rawName === 'multi_replace_file_content') {
    return `Editing ${shortenTargetPath(pathParam)}`;
  }

  if (rawName === 'search_web') {
    const q =
      (typeof params.query === 'string' && params.query) ||
      (typeof params.Query === 'string' && params.Query) ||
      '';
    return q ? `Searching web: ${q.slice(0, 42)}` : 'Searching the web';
  }

  if (rawName === 'run_command') {
    const cmd =
      (typeof params.CommandLine === 'string' && params.CommandLine.trim()) ||
      (typeof params.command === 'string' && params.command.trim()) ||
      '';
    if (/^ffprobe\b/i.test(cmd)) return 'Inspecting media metadata & streams (ffprobe)';
    if (/^ffmpeg\b/i.test(cmd)) return 'Processing media frames (ffmpeg)';
    if (/^(python|python3|py)\b/i.test(cmd)) return 'Running Python script';
    if (/^(git)\s+(\S+)/i.test(cmd)) {
      const sub = /^(git)\s+(\S+)/i.exec(cmd)?.[2] ?? '';
      return `Running git ${sub}`;
    }
    const firstToken = cmd.split(/\s+/)[0]?.replace(/^['"]|['"]$/g, '') || 'command';
    return `Running ${firstToken}`;
  }

  if (rawName === 'call_mcp_tool' && mcpToolName !== 'call_mcp_tool') {
    return `Running ${mcpToolName.replace(/^takt_/, '').replace(/_/g, ' ')}`;
  }

  return `Running ${rawName.replace(/_/g, ' ')}`;
}

export function extractLiveThoughtSnippet(thoughts: string | null | undefined): string | null {
  if (!thoughts) return null;
  const lines = thoughts
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*-\s]+/, '').replace(/\*\*/g, '').trim())
    .filter((l) => l.length >= 6);
  if (lines.length === 0) return null;
  const last = lines[lines.length - 1];
  return last.length > 68 ? `${last.slice(0, 65).trimEnd()}...` : last;
}

export function describeMessageLiveActivity(opts: {
  traces: ToolTraceItem[];
  thoughts?: string | null;
  hasRenderedText: boolean;
}): string | null {
  // 1. Prefer an actively running tool trace
  for (let i = opts.traces.length - 1; i >= 0; i--) {
    if (opts.traces[i].state === 'running') {
      return describeToolTraceActivity(opts.traces[i]);
    }
  }

  // 2. If between tool calls and no final wrap-up text yet, show the latest completed step or thought
  if (opts.traces.length > 0) {
    const latest = opts.traces[opts.traces.length - 1];
    return describeToolTraceActivity(latest);
  }

  // 3. Otherwise surface a concise reasoning snippet if the model is streaming thoughts
  const thoughtSnippet = extractLiveThoughtSnippet(opts.thoughts);
  if (thoughtSnippet) {
    return thoughtSnippet;
  }

  return null;
}
