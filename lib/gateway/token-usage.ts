import type { IntermediateUsage } from "@/lib/gateway/protocol-adapters/intermediate";
import { countTextTokens } from "@/lib/gateway/tokenizer";

export type TokenUsageSource = "usage" | "local" | "estimated";

export type ResolvedTokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  source: TokenUsageSource;
  remotePromptTokens: number | null;
  remoteCompletionTokens: number | null;
  remoteTextTokens: number | null;
  remoteTotalTokens: number | null;
  remoteReasoningTokens: number | null;
  // 懒求值下，上游有对应明细时本地计数不计算，用 null 表示"未计算"（区别于真实的 0）
  localPromptTokens: number | null;
  localCompletionTokens: number | null;
  localReasoningTokens: number | null;
  localTotalTokens: number | null;
  reasoningTokens: number;
  outputTpsTokens: number;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  cacheMissTokens: number | null;
};

function normalizeTokenCount(value: unknown, fallback: number) {
  const count = Number(value);
  return Number.isFinite(count) ? Math.max(0, Math.round(count)) : fallback;
}

export function resolveTokenUsage(options: {
  usage: IntermediateUsage | null | undefined;
  // 懒求值：仅在上游未返回 prompt_tokens 时才真正分词，避免每请求同步预计算大 prompt
  localPromptTokens: () => number;
  completionText: string;
  reasoningText?: string;
  model: string;
}): ResolvedTokenUsage {
  // 输出侧分词同样懒求值 + 记忆化：上游给了 completion/reasoning 明细时无需本地分词
  let completionCache: number | null = null;
  let reasoningCache: number | null = null;
  const localCompletion = () => {
    if (completionCache === null) completionCache = Math.max(0, countTextTokens(options.completionText, options.model));
    return completionCache;
  };
  const localReasoning = () => {
    if (reasoningCache === null) reasoningCache = Math.max(0, countTextTokens(options.reasoningText ?? "", options.model));
    return reasoningCache;
  };

  // prompt 侧也做记忆化，避免调用方传入未缓存的惰性函数时被重复分词
  let promptCache: number | null = null;
  const localPrompt = () => {
    if (promptCache === null) promptCache = Math.max(0, options.localPromptTokens());
    return promptCache;
  };

  if (options.usage) {
    // 上游给了有效 prompt_tokens 就用上游的；非有限值时才回退到本地分词（此时才触发懒求值）
    const remotePrompt = Number(options.usage.prompt_tokens);
    const hasRemotePrompt = Number.isFinite(remotePrompt) && Math.round(remotePrompt) >= 0;
    const promptTokens = hasRemotePrompt ? Math.max(0, Math.round(remotePrompt)) : localPrompt();
    const remoteCompletionRaw = Number(options.usage.completion_tokens);
    // 与流式侧 usage-fallback 的 positiveCount(...) > 0 口径一致：上游给 0（推理模型常见）时回退本地分词
    const hasRemoteCompletion = Number.isFinite(remoteCompletionRaw) && Math.round(remoteCompletionRaw) > 0;
    const remoteCompletionTokens = hasRemoteCompletion ? Math.max(0, Math.round(remoteCompletionRaw)) : 0;
    const totalTokens = Math.max(
      normalizeTokenCount(options.usage.total_tokens, promptTokens + remoteCompletionTokens),
      promptTokens + remoteCompletionTokens,
    );
    const remoteReasoningTokens = options.usage.reasoning_tokens === undefined
      ? null
      : normalizeTokenCount(options.usage.reasoning_tokens, 0);
    const remoteTextTokens = options.usage.text_tokens === undefined
      ? null
      : normalizeTokenCount(options.usage.text_tokens, 0);
    // reasoning 缺明细时才回退本地分词；completion 有上游值就以上游为准（不覆盖），
    // 仅在上游完全没给 completion_tokens 时才用本地分词兜底
    const reasoningTokens = remoteReasoningTokens ?? localReasoning();
    const completionTokens = hasRemoteCompletion
      ? remoteCompletionTokens
      : remoteTextTokens ?? localCompletion();
    // 本地口径仅在回退时才有意义；未计算时用 null 表示"未计算"，避免与真实的 0 混淆
    return {
      promptTokens,
      completionTokens,
      totalTokens,
      source: "usage",
      remotePromptTokens: promptTokens,
      remoteCompletionTokens,
      remoteTextTokens,
      remoteTotalTokens: totalTokens,
      remoteReasoningTokens,
      // 本地口径仅在回退时才有意义；未计算时用 null 表示"未计算"（区别于真实的 0）
      localPromptTokens: hasRemotePrompt ? null : promptTokens,
      localCompletionTokens: completionCache,
      localReasoningTokens: reasoningCache,
      localTotalTokens: null,
      reasoningTokens,
      outputTpsTokens: completionTokens + reasoningTokens,
      cacheReadTokens: options.usage.cache_read_tokens === undefined
        ? null
        : normalizeTokenCount(options.usage.cache_read_tokens, 0),
      cacheCreationTokens: options.usage.cache_creation_tokens === undefined
        ? null
        : normalizeTokenCount(options.usage.cache_creation_tokens, 0),
      cacheMissTokens: options.usage.cache_miss_tokens === undefined
        ? null
        : normalizeTokenCount(options.usage.cache_miss_tokens, 0),
    };
  }

  const localPromptTokens = localPrompt();
  const localCompletionTokens = localCompletion();
  const localReasoningTokens = localReasoning();
  return {
    promptTokens: localPromptTokens,
    completionTokens: localCompletionTokens,
    totalTokens: localPromptTokens + localCompletionTokens + localReasoningTokens,
    source: "local",
    remotePromptTokens: null,
    remoteCompletionTokens: null,
    remoteTextTokens: null,
    remoteTotalTokens: null,
    remoteReasoningTokens: null,
    localPromptTokens,
    localCompletionTokens,
    localReasoningTokens,
    localTotalTokens: localPromptTokens + localCompletionTokens + localReasoningTokens,
    reasoningTokens: localReasoningTokens,
    outputTpsTokens: localCompletionTokens + localReasoningTokens,
    cacheReadTokens: null,
    cacheCreationTokens: null,
    cacheMissTokens: null,
  };
}

export function tokenUsageMetadata(usage: ResolvedTokenUsage) {
  const cacheUsage = {
    ...(usage.cacheReadTokens !== null ? { read_tokens: usage.cacheReadTokens } : {}),
    ...(usage.cacheCreationTokens !== null ? { creation_tokens: usage.cacheCreationTokens } : {}),
    ...(usage.cacheMissTokens !== null ? { miss_tokens: usage.cacheMissTokens } : {}),
  };
  const hasCacheUsage = Object.keys(cacheUsage).length > 0;

  return {
    token_usage: {
      remote: usage.remotePromptTokens === null
        ? null
        : {
            prompt_tokens: usage.remotePromptTokens,
            completion_tokens: usage.remoteCompletionTokens,
            total_tokens: usage.remoteTotalTokens,
            ...(usage.remoteTextTokens !== null ? { text_tokens: usage.remoteTextTokens } : {}),
            ...(usage.remoteReasoningTokens !== null ? { reasoning_tokens: usage.remoteReasoningTokens } : {}),
            ...(hasCacheUsage ? { cache: cacheUsage } : {}),
          },
      local: {
        prompt_tokens: usage.localPromptTokens,
        completion_tokens: usage.localCompletionTokens,
        reasoning_tokens: usage.localReasoningTokens,
        total_tokens: usage.localTotalTokens,
      },
    },
  };
}
