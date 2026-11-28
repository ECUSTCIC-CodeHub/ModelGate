"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PLAYGROUND_DEFAULTS,
  PLAYGROUND_NUMERIC_LIMITS,
  PLAYGROUND_PARAM_FIELDS,
  protocolForModel,
  type PlaygroundConfig,
  type PlaygroundDraftKey,
  type PlaygroundKey,
  type PlaygroundMessage,
  type PlaygroundModel,
  type PlaygroundToggleKey,
} from "./playground-model";
import { loadPlaygroundConfig, savePlaygroundConfig } from "./playground-config";
import { fetchPlaygroundPreflight, fetchPlaygroundSession } from "./playground-api";
import { PlaygroundUpstreamError, runPlayground } from "./playground-runner";

export type PlaygroundNotice = {
  tone: "error" | "warning" | "info";
  message: string;
} | null;

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function getApiMessage(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const error = record.error;
    if (typeof error === "string") return error;
    if (error && typeof error === "object" && typeof (error as Record<string, unknown>).message === "string") {
      return (error as Record<string, unknown>).message as string;
    }
    if (typeof record.message === "string") return record.message;
  }
  return fallback;
}

export function usePlayground() {
  // 首屏必须用和服务端一致的默认值：直接在初始化里读 localStorage 会让客户端首次渲染
  // 与服务端 HTML 不一致，整页水合失败、按钮点不动。存量配置在挂载后再补上。
  const [config, setConfig] = useState<PlaygroundConfig>(PLAYGROUND_DEFAULTS);
  const [configReady, setConfigReady] = useState(false);
  const [models, setModels] = useState<PlaygroundModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [key, setKey] = useState<PlaygroundKey | null>(null);
  const [keyLoading, setKeyLoading] = useState(true);
  const [messages, setMessages] = useState<PlaygroundMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [notice, setNotice] = useState<PlaygroundNotice>(null);
  const [running, setRunning] = useState(false);
  const [rawEvents, setRawEvents] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const busyKeysRef = useRef(new Set<string>());
  // 并发闸门必须是 ref：running 是 state，同一帧里连按两次 send() 读到的都还是旧值
  const runningRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    // 保存也要跳过「还没挂载完」的这一刻，否则默认值会覆盖掉用户的历史配置
    void Promise.resolve().then(() => {
      if (cancelled) return;
      setConfig(loadPlaygroundConfig());
      setConfigReady(true);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!configReady) return;
    void Promise.resolve().then(() => savePlaygroundConfig(config));
  }, [config, configReady]);

  // 进页面先问一次前置条件：没有可访问模型、没有可用密钥时，直接把话写在界面上，
  // 而不是等用户敲完问题、点了发送才报错。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetchPlaygroundPreflight();
        const payload = await response.json().catch(() => null) as {
          data?: { model?: string };
          error?: string | null;
        } | null;
        if (cancelled) return;
        if (payload?.error) {
          setNotice({ tone: "warning", message: payload.error });
          return;
        }
        const modelsResponse = await fetch("/api/dashboard/available-models", { cache: "no-store" });
        if (cancelled) return;
        const modelsPayload = await modelsResponse.json().catch(() => null) as {
          data?: Array<Record<string, unknown>>;
        } | null;
        const rows = Array.isArray(modelsPayload?.data) ? modelsPayload!.data : [];
        const next = rows
          .filter((row) => typeof row.id === "string" && Array.isArray(row.supported_protocols))
          .map((row) => ({
            id: row.id as string,
            supports_vision: row.supports_vision === true || row.supports_vision === 1,
            supported_protocols: (row.supported_protocols as unknown[]).filter((item): item is string => typeof item === "string"),
          }))
          .sort((a, b) => a.id.localeCompare(b.id));
        const usable = next.filter((row) => ["chat_completions", "responses", "anthropic_messages"].some((p) => row.supported_protocols.includes(p)));
        setModels(usable);
        setConfig((current) => {
          if (current.model && usable.some((m) => m.id === current.model)) return current;
          const fallback = usable[0]?.id ?? "";
          return { ...current, model: fallback };
        });
      } catch {
        if (!cancelled) setNotice({ tone: "error", message: "无法加载可用模型，请刷新后重试。" });
      } finally {
        if (!cancelled) setModelsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const acquireKey = useCallback(async (preferredKeyId: number | null) => {
    setKeyLoading(true);
    try {
      const response = await fetchPlaygroundSession(preferredKeyId, [...busyKeysRef.current]);
      const payload = await response.json().catch(() => null) as {
        data?: { key?: string; key_id?: number; name?: string; source?: PlaygroundKey["source"] };
        message?: string;
        error?: string | { message?: string };
      } | null;
      if (!response.ok || !payload?.data?.key) {
        setKey(null);
        setNotice({ tone: "warning", message: getApiMessage(payload, "没有可用的 API Key，请先在「密钥管理」中创建一个。") });
        return null;
      }
      const next: PlaygroundKey = {
        key: payload.data.key,
        key_id: Number(payload.data.key_id ?? 0),
        name: String(payload.data.name ?? ""),
        source: payload.data.source === "fallback" ? "fallback" : "standing",
      };
      setKey(next);
      return next;
    } catch {
      setNotice({ tone: "error", message: "获取试跑密钥失败，请刷新后重试。" });
      return null;
    } finally {
      setKeyLoading(false);
    }
  }, []);

  // acquireKey 一进来就会置 keyLoading，同步调用会触发级联渲染；
  // 挪到微任务里，只留一次真正的请求。
  useEffect(() => {
    const timer = setTimeout(() => { void acquireKey(null); }, 0);
    return () => clearTimeout(timer);
  }, [acquireKey]);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  const selectedModel = useMemo(
    () => models.find((model) => model.id === config.model) ?? null,
    [models, config.model],
  );

  useEffect(() => {
    const next = protocolForModel(selectedModel, config.protocol);
    if (next === config.protocol) return;
    const timer = setTimeout(() => {
      setConfig((current) => (current.protocol === next ? current : { ...current, protocol: next }));
    }, 0);
    return () => clearTimeout(timer);
  }, [selectedModel, config.protocol]);

  function updateConfig(patch: Partial<typeof config>) {
    setConfig((current) => ({ ...current, ...patch }));
  }

  // 草稿值永远保存，开启中的字段同步更新实际下发值，这样拖动滑杆时不至于每一下都动开关状态。
  // 这里只钳区间：滑杆的 step 只是好拖，输入框允许任意合法小数（0.75 不能被吸附成 0.8）；
  // 整数型字段（step >= 1）仍取整。
  function setNumber(draftKey: PlaygroundDraftKey, value: number) {
    const field = PLAYGROUND_PARAM_FIELDS.find((item) => item.draftKey === draftKey);
    if (!field) return;
    const limit = PLAYGROUND_NUMERIC_LIMITS[field.key];
    if (!Number.isFinite(value)) return;
    const clamped = Math.min(limit.max, Math.max(limit.min, value));
    const next = limit.step >= 1 ? Math.round(clamped) : Number(clamped.toFixed(6));
    setConfig((current) => ({
      ...current,
      [draftKey]: next,
      ...(current[field.key] !== null ? { [field.key]: next } : {}),
    }));
  }

  // seed 是字符串：非空即开启，关掉时指针清空、草稿保留
  function toggleParam(key: PlaygroundToggleKey, enabled: boolean) {
    if (key === "seed") {
      // seed 的草稿为空时给一个确定值，否则「开启但没值」等于没开；草稿同步写回，
      // 免得用户关掉再打开时看到的值和输入框里的不一致
      setConfig((current) => {
        const next = enabled ? current.seedDraft || "42" : "";
        return { ...current, seed: next, seedDraft: enabled ? next : current.seedDraft };
      });
      return;
    }
    const field = PLAYGROUND_PARAM_FIELDS.find((item) => item.key === key);
    if (!field) return;
    setConfig((current) => ({ ...current, [key]: enabled ? current[field.draftKey] : null }));
  }

  // seed 按 32 位整数上限截断，否则用户填 10 位数会原样发给上游换回 400
  function setSeed(value: string) {
    const limit = PLAYGROUND_NUMERIC_LIMITS.seed;
    const digits = value.replace(/[^\d]/g, "").slice(0, String(limit.max).length);
    const clamped = digits === "" ? "" : String(Math.min(Number(digits), limit.max));
    setConfig((current) => ({ ...current, seed: clamped, seedDraft: clamped }));
  }

  function addImage(url: string) {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (!/^(https?:\/\/|data:image\/)/i.test(trimmed)) {
      setNotice({ tone: "warning", message: "只支持 http(s) 图片地址或粘贴的图片数据。" });
      return;
    }
    if (images.length >= 6) {
      setNotice({ tone: "warning", message: "一次最多附带 6 张图片。" });
      return;
    }
    if (images.some((item) => item === trimmed)) {
      setNotice({ tone: "warning", message: "这张图片已经添加过了。" });
      return;
    }
    setImages((current) => [...current, trimmed]);
  }

  function removeImage(index: number) {
    setImages((current) => current.filter((_, i) => i !== index));
  }

  function clearImages() {
    setImages([]);
  }

  function resetConversation() {
    abortRef.current?.abort();
    setMessages([]);
    setRawEvents([]);
    setNotice(null);
  }

  function stop() {
    abortRef.current?.abort();
  }

  async function send(retryFrom?: PlaygroundMessage[]) {
    // 没有这道闸门时，连按两次发送会在 busy_keys 登记前各自挑到同一枚密钥，
    // 服务端的「避开占用中密钥」就白写了
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      await runSend(retryFrom);
    } finally {
      runningRef.current = false;
    }
  }

  async function runSend(retryFrom?: PlaygroundMessage[]) {
    const prompt = draft.trim();
    const history = retryFrom ?? messages;
    if (!retryFrom && !prompt) return;
    if (!config.model) {
      setNotice({ tone: "warning", message: "请先选择一个可用的模型。" });
      return;
    }

    const currentKey = key ?? await acquireKey(null);
    if (!currentKey) return;

    const userMessage: PlaygroundMessage | null = retryFrom ? null : {
      id: newId(),
      role: "user",
      content: prompt,
      reasoning: "",
      images,
      status: "done",
      error: "",
      createdAt: Date.now(),
      durationMs: null,
      firstTokenMs: null,
      inputTokens: null,
      outputTokens: null,
    };

    const base = userMessage ? [...messages, userMessage] : history;
    // 重试要沿用那条用户消息自己的附图，而不是当前输入框里还挂着的图
    const lastUser = [...base].reverse().find((message) => message.role === "user") ?? null;
    const attachedImages = userMessage ? userMessage.images : lastUser?.images ?? [];
    const assistantId = newId();
    const assistant: PlaygroundMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      reasoning: "",
      images: [],
      status: "streaming",
      error: "",
      createdAt: Date.now(),
      durationMs: null,
      firstTokenMs: null,
      inputTokens: null,
      outputTokens: null,
    };

    setMessages([...base, assistant]);
    setDraft("");
    setRunning(true);
    setNotice(null);
    setRawEvents([]);
    busyKeysRef.current.add(currentKey.key);

    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = performance.now();

    // 增量是追加式的：正文与推理各自在自己的字段上累加，
    // 不能把 patch 整个展开进消息对象（会多出并不存在的 text 字段，正文也永远拼不上）。
    const appendDelta = (delta: { text?: string; reasoning?: string }) => {
      if (!delta.text && !delta.reasoning) return;
      setMessages((current) => current.map((message) => {
        if (message.id !== assistantId) return message;
        return {
          ...message,
          content: message.content + (delta.text ?? ""),
          reasoning: message.reasoning + (delta.reasoning ?? ""),
        };
      }));
    };

    try {
      const result = await runPlayground(
        {
          key: currentKey.key,

          config: { ...config, protocol: config.protocol },
          messages: base.map((message) => ({ role: message.role, content: message.content })),
          images: attachedImages,
          stream: config.stream,
        },
        {
          signal: controller.signal,
          onDelta: (delta) => appendDelta(delta),
          onUsage: (usage) => {
            setMessages((current) => current.map((message) => message.id === assistantId
              ? { ...message, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }
              : message));
          },
          onEvent: (raw) => setRawEvents((current) => (current.length >= 200 ? current : [...current, raw])),
        },
      );
      const durationMs = Math.round(performance.now() - startedAt);
      setMessages((current) => current.map((message) => message.id === assistantId
        ? {
            ...message,
            status: result.interrupted ? "interrupted" : "done",
            durationMs,
            firstTokenMs: result.firstTokenMs,
          }
        : message));
    } catch (error) {
      const aborted = typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError";
      const message = aborted ? "已停止生成。" : (error instanceof Error ? error.message : "试跑失败。");
      // 上游在吐过一部分内容后才报错时，把已收到的正文一并保留，别让错误把内容抹掉
      const partial = error instanceof PlaygroundUpstreamError ? error.partial : null;
      setMessages((current) => current.map((item) => item.id === assistantId
        ? {
            ...item,
            content: partial ? partial.text : item.content,
            reasoning: partial ? partial.reasoning : item.reasoning,
            firstTokenMs: partial ? partial.firstTokenMs : item.firstTokenMs,
            status: aborted ? "stopped" : "error",
            error: aborted ? "" : message,
            durationMs: Math.round(performance.now() - startedAt),
          }
        : item));
      if (!aborted) setNotice({ tone: "error", message });
    } finally {
      busyKeysRef.current.delete(currentKey.key);
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
      if (userMessage) setImages([]);
    }
  }

  function retryLast() {
    if (running) return;
    const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
    if (lastUserIndex === -1) return;
    void send(messages.slice(0, lastUserIndex + 1));
  }

  function editLastUser() {
    const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
    if (lastUserIndex === -1) return;
    const target = messages[lastUserIndex];
    setDraft(target.content);
    setImages(target.images);
    setMessages(messages.slice(0, lastUserIndex));
  }

  return {
    abortRef,
    acquireKey,
    addImage,
    clearImages,
    config,
    draft,
    editLastUser,
    images,
    key,
    keyLoading,
    messages,
    models,
    modelsLoading,
    notice,
    rawEvents,
    removeImage,
    resetConversation,
    retryLast,
    running,
    selectedModel,
    send: () => void send(),
    retrying: running,
    setConfig: updateConfig,
    setDraft,
    setNumber,
    setNotice,
    setSeed,
    stop,
    toggleParam,
    updateConfig,
  };
}

