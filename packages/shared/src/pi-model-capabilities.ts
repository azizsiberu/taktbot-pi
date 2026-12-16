export const PI_MODEL_INPUT_MODALITIES = ['text', 'image', 'audio', 'video', 'pdf'] as const;

export type PiModelInputModality = (typeof PI_MODEL_INPUT_MODALITIES)[number];

export type PiModelCapabilitySource = 'endpoint' | 'catalog' | 'heuristic' | 'manual';

export const DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW = 128_000;
export const DEFAULT_CUSTOM_MODEL_MAX_TOKENS = 16_384;

export interface InferredModelCapabilities {
  input: PiModelInputModality[];
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
}

const MODALITY_ALIASES: Record<string, PiModelInputModality> = {
  text: 'text',
  image: 'image',
  images: 'image',
  vision: 'image',
  photo: 'image',
  audio: 'audio',
  speech: 'audio',
  voice: 'audio',
  video: 'video',
  pdf: 'pdf',
  file: 'pdf',
  files: 'pdf',
  document: 'pdf',
  documents: 'pdf',
};

/**
 * Normalizes raw modality names into canonical PiModelInputModality values,
 * always including "text" in canonical order.
 */
export function normalizePiModelModalities(
  raw?: readonly string[] | null
): PiModelInputModality[] {
  const found = new Set<PiModelInputModality>(['text']);
  if (raw) {
    for (const entry of raw) {
      if (typeof entry !== 'string') continue;
      const mapped = MODALITY_ALIASES[entry.trim().toLowerCase()];
      if (mapped) found.add(mapped);
    }
  }
  return PI_MODEL_INPUT_MODALITIES.filter((modality) => found.has(modality));
}

/**
 * Maps a raw modality token to a canonical PiModelInputModality when recognized.
 */
export function parsePiModelModality(value: unknown): PiModelInputModality | null {
  if (typeof value !== 'string') return null;
  return MODALITY_ALIASES[value.trim().toLowerCase()] ?? null;
}

/**
 * Infers likely multimodal input support, reasoning capability, and default token
 * limits from a custom model ID (and optional API format) when an endpoint does
 * not report explicit metadata.
 */
export function inferCustomModelCapabilities(
  modelId: string,
  _apiType?: string
): InferredModelCapabilities {
  const raw = modelId.trim().toLowerCase();
  if (!raw) {
    return {
      input: ['text'],
      reasoning: false,
      contextWindow: DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW,
      maxTokens: DEFAULT_CUSTOM_MODEL_MAX_TOKENS,
    };
  }

  const tail = (raw.split('/').pop() ?? raw).replace(/_/g, '-');

  // Guard against non-multimodal utility models (embeddings, rerankers, moderation).
  if (/(?:^|[-/:.])(?:(?:text-)?embed(?:ding)?s?|rerank|moderation)(?:$|[-/:.])/.test(tail)) {
    return {
      input: ['text'],
      reasoning: false,
      contextWindow: 8_192,
      maxTokens: 4_096,
    };
  }

  // Dedicated speech / transcription / TTS models.
  if (/(?:^|[-/:.])(?:whisper|tts|transcribe)(?:$|[-/:.])/.test(tail)) {
    return {
      input: ['text', 'audio'],
      reasoning: false,
      contextWindow: DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW,
      maxTokens: DEFAULT_CUSTOM_MODEL_MAX_TOKENS,
    };
  }

  const isGeminiMultimodal = /(?:^|[-/:])gemini-(?:1[.-]5|[2-9])(?:$|[-/:.])/.test(tail);
  const isClaude3Or4 = /(?:^|[-/:])claude-(?:3|4|sonnet|opus|haiku)(?:$|[-/:.])/.test(tail);
  const isClaude35Plus =
    /(?:^|[-/:])claude-(?:3[.-][5-9]|4|(?:sonnet|opus|haiku)-4)(?:$|[-/:.])/.test(tail);
  const isClaudeReasoning =
    /(?:^|[-/:])claude-(?:3[.-][7-9]|4|(?:sonnet|opus|haiku)-4)(?:$|[-/:.])/.test(tail);
  const isGpt4o = /(?:^|[-/:])gpt-4o(?:$|[-/:.])/.test(tail);
  const isGpt41 = /(?:^|[-/:])gpt-4[.-]1(?:$|[-/:.])/.test(tail);
  const isGpt45 = /(?:^|[-/:])gpt-4[.-]5(?:$|[-/:.])/.test(tail);
  const isGpt5 = /(?:^|[-/:])gpt-5(?:$|[-/:.])/.test(tail);
  const isOpenAiOSeries = /(?:^|[-/:])o[134](?:$|[-/:.])/.test(tail);

  const modalities = new Set<PiModelInputModality>(['text']);

  const hasVision =
    isGpt4o ||
    isGpt41 ||
    isGpt45 ||
    isGpt5 ||
    isOpenAiOSeries ||
    /(?:^|[-/:])gpt-4-(?:vision|turbo)(?:$|[-/:.])/.test(tail) ||
    isClaude3Or4 ||
    isGeminiMultimodal ||
    /(?:^|[-/:])qwen(?:[23](?:[.-]5|p5)?)?-vl(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])qwen-?3[.-]5(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])llama-?3[.-]2.*vision/.test(tail) ||
    /(?:^|[-/:])llama-?4(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])pixtral(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])mistral-(?:small|medium|large)-3(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])grok-(?:2-vision|3|4)(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])kimi-vl(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])glm-4(?:\.\d+)?v(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])(?:internvl|minicpm-v|llava|moondream|command-a-vision|deepseek-vl)(?:$|[-/:.\d])/.test(tail) ||
    /(?:^|[-/:])gemma-?3(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])(?:vision|omni|multimodal)(?:$|[-/:.])/.test(tail) ||
    /-vl(?:$|[-/:.])/.test(tail);

  if (hasVision) modalities.add('image');

  const hasAudio =
    isGeminiMultimodal ||
    /(?:^|[-/:])gpt-(?:4o-audio|4o-realtime|realtime)(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])qwen(?:2|2[.-]5|3)?-(?:audio|omni)(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])(?:voxtral|ultravox|whisper)(?:$|[-/:.\d])/.test(tail) ||
    /-audio(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])omni(?:$|[-/:.])/.test(tail) ||
    /-omni(?:$|[-/:.])/.test(tail);

  if (hasAudio) modalities.add('audio');

  const hasVideo = isGeminiMultimodal;
  if (hasVideo) modalities.add('video');

  const hasPdf =
    isGeminiMultimodal || isClaude35Plus || isGpt4o || isGpt41 || isGpt45 || isGpt5;
  if (hasPdf) modalities.add('pdf');

  const reasoning =
    isOpenAiOSeries ||
    isGpt5 ||
    /(?:^|[-/:])deepseek-(?:r1|reasoner)(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])qwq(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])qwen-?3(?:$|[-/:.])/.test(tail) ||
    isClaudeReasoning ||
    /(?:^|[-/:])gemini-(?:2[.-]5|[3-9])(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])grok-(?:3-mini|4)(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])kimi-k2(?:$|[-/:.])/.test(tail) ||
    /(?:^|[-/:])(?:thinking|reasoner)(?:$|[-/:.])/.test(tail) ||
    /-(?:thinking|reasoner)(?:$|[-/:.])/.test(tail);

  let contextWindow = DEFAULT_CUSTOM_MODEL_CONTEXT_WINDOW;
  let maxTokens = DEFAULT_CUSTOM_MODEL_MAX_TOKENS;

  if (isGeminiMultimodal) {
    contextWindow = 1_048_576;
    maxTokens = /(?:^|[-/:])gemini-(?:2[.-]5|[3-9])(?:$|[-/:.])/.test(tail) ? 65_536 : 8_192;
  } else if (isClaude3Or4) {
    contextWindow = 200_000;
    maxTokens = isClaudeReasoning ? 64_000 : 16_384;
  } else if (isGpt41) {
    contextWindow = 1_047_576;
    maxTokens = 32_768;
  } else if (isGpt5) {
    contextWindow = 400_000;
    maxTokens = 128_000;
  } else if (isOpenAiOSeries) {
    contextWindow = 200_000;
    maxTokens = 100_000;
  }

  return {
    input: PI_MODEL_INPUT_MODALITIES.filter((modality) => modalities.has(modality)),
    reasoning,
    contextWindow,
    maxTokens,
  };
}
