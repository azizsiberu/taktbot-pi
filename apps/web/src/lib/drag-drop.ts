/**
 * Helpers for tracking nested file drag-and-drop overlays without flickering
 * or leaving overlays stuck when a child handles the drop or the user cancels.
 */

export interface DragTargetLike {
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) => void;
}

export function hasDraggedFiles(
  dataTransfer: { types?: ArrayLike<string> | null } | null | undefined
): boolean {
  const types = dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

export interface DragDepthState {
  depth: number;
  active: boolean;
}

export function onFileDragEnter(state: DragDepthState, hasFiles: boolean): DragDepthState {
  if (!hasFiles) return state;
  const depth = state.depth + 1;
  return { depth, active: true };
}

export function onFileDragOver(state: DragDepthState, hasFiles: boolean): DragDepthState {
  if (!hasFiles) return state;
  return { depth: Math.max(1, state.depth), active: true };
}

export function onFileDragLeave(state: DragDepthState, leftContainer: boolean): DragDepthState {
  if (leftContainer) {
    return { depth: 0, active: false };
  }
  const depth = Math.max(0, state.depth - 1);
  return { depth, active: depth > 0 };
}

export function resetDragDepth(): DragDepthState {
  return { depth: 0, active: false };
}

/**
 * Registers capture-phase drop/dragend cleanup plus blur and optional Escape listeners
 * so drag overlays always clear even if a nested drop target stops propagation
 * or the user cancels outside the container.
 */
export function attachWindowDragCleanup(
  target: DragTargetLike,
  onClear: () => void,
  options?: { includeEscape?: boolean }
): () => void {
  const clear = () => onClear();
  const onKeyDown = (event: Event) => {
    if ((event as KeyboardEvent).key === 'Escape') {
      onClear();
    }
  };

  target.addEventListener('drop', clear, true);
  target.addEventListener('dragend', clear, true);
  target.addEventListener('blur', clear);
  if (options?.includeEscape) {
    target.addEventListener('keydown', onKeyDown);
  }

  return () => {
    target.removeEventListener('drop', clear, true);
    target.removeEventListener('dragend', clear, true);
    target.removeEventListener('blur', clear);
    if (options?.includeEscape) {
      target.removeEventListener('keydown', onKeyDown);
    }
  };
}
