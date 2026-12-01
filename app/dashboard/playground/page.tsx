"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Info, MessagesSquare, SlidersHorizontal, X } from "lucide-react";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { useAuthProfile } from "@/components/providers/auth-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getCachedProfile, ensureLoggedIn } from "@/lib/auth/client-auth";
import { PLAYGROUND_ENDPOINT, PLAYGROUND_PARAM_FIELDS, PLAYGROUND_PARAM_SUPPORT } from "./playground-model";
import { buildPlaygroundRequest } from "./playground-protocols";
import { PlaygroundComposer } from "./playground-composer";
import { PlaygroundImagesField } from "./playground-images-field";
import { PlaygroundKeyStatus, PlaygroundModelPicker } from "./playground-model-picker";
import { PlaygroundMessages } from "./playground-messages";
import { PlaygroundParamsPanel } from "./playground-params-panel";
import { PlaygroundReplayPanel } from "./playground-replay-panel";
import { usePlayground } from "./use-playground";

const SUGGESTIONS = [
  "用三句话解释什么是 LLM 网关。",
  "写一个 MySQL 分页查询，并说明为何不用 OFFSET。",
  "把这段中文翻译成英文，并保留技术术语。",
];

export default function PlaygroundPage() {
  const router = useRouter();
  const initialProfile = useAuthProfile();
  const [role, setRole] = useState<"admin" | "user">(() => initialProfile?.role ?? getCachedProfile()?.role ?? "user");
  const [paramsOpen, setParamsOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const playground = usePlayground();
  const { config, draft, images, key, keyLoading, messages, models, modelsLoading, notice, running, rawEvents } = playground;

  useEffect(() => {
    void (async () => {
      const profile = await ensureLoggedIn(router);
      if (profile) setRole(profile.role as "admin" | "user");
    })();
  }, [router]);

  // 新消息与流式增量都要把视口贴到底部，否则输出会跑到屏幕外
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [messages]);

  // 预览直接用真正拼请求体那套函数，界面和发出去的字节才不会各说各的
  const requestPreview = useMemo(() => {
    if (!requestOpen) return "";
    if (running) return "（请求进行中，完成后更新预览）";
    const history = messages
      .filter((message) => message.content.trim() !== "" || message.images.length > 0)
      .map((message) => ({ role: message.role, content: message.content, images: message.images }));
    const prompt = draft.trim();
    const requestHistory = [
      ...history,
      ...(prompt ? [{ role: "user" as const, content: prompt, images }] : []),
    ];
    if (requestHistory.length === 0) return "（还没有可发送的消息）";
    const request = buildPlaygroundRequest(config, requestHistory);
    return `${request.url}\n${JSON.stringify(request.body, null, 2)}`;
  }, [requestOpen, running, config, messages, images, draft]);

  function pasteImage(file: File) {
    if (file.size > 3 * 1024 * 1024) {
      playground.setNotice({ tone: "warning", message: "粘贴的图片超过 3 MB，请压缩后再用。" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") playground.addImage(reader.result);
    };
    reader.onerror = () => playground.setNotice({ tone: "error", message: "读取粘贴的图片失败。" });
    reader.readAsDataURL(file);
  }

  const disabled = running || !key;
  const protocolOptions: Array<"chat_completions" | "responses" | "anthropic_messages"> = playground.selectedModel
    ? (["chat_completions", "responses", "anthropic_messages"] as const).filter(
        (protocol) => playground.selectedModel!.supported_protocols.includes(protocol),
      )
    : ["chat_completions"];

  // 摘要只说当前协议下真正会下发的项，全部关闭就写「默认」；
  // 开了但当前协议不支持的项不算数，否则折叠状态下会让人以为参数正在生效
  const parameterSummary = useMemo(() => {
    const labels = PLAYGROUND_PARAM_FIELDS.filter(
      (field) => config[field.key] !== null && PLAYGROUND_PARAM_SUPPORT[field.key][config.protocol],
    ).map((field) => field.label);
    if (config.seed !== "" && PLAYGROUND_PARAM_SUPPORT.seed[config.protocol]) labels.push("Seed");
    return labels.length === 0 ? "默认" : labels.join(" · ");
  }, [config]);

  return (
    <DashboardShell
      role={role}
      title="操练场"
      subtitle="把请求直接打到网关：换模型、调参数、看真实回复与用量，确认没问题再把同一套参数搬到你的客户端。"
      right={
        <Button variant="outline" size="sm" onClick={() => playground.resetConversation()} disabled={messages.length === 0 || running}>
          <MessagesSquare className="size-3.5" />
          新对话
        </Button>
      }
    >
      <div className="flex min-h-0 flex-col gap-3 pb-6 lg:h-[calc(100vh-10rem)] lg:flex-row">
        <Card className="flex min-h-0 flex-col lg:w-[19rem] lg:shrink-0">
          <CardContent className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pt-5">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-[var(--color-foreground-secondary)]">模型</p>
              <PlaygroundModelPicker
                models={models}
                value={config.model}
                loading={modelsLoading}
                disabled={running}
                onChange={(model) => playground.updateConfig({ model })}
              />
            </div>

            <PlaygroundKeyStatus keyInfo={key} loading={keyLoading} />

            <div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-full justify-start px-1 text-xs"
                onClick={() => setParamsOpen((open) => !open)}
                aria-expanded={paramsOpen}
              >
                <SlidersHorizontal className="size-3.5" />
                采样参数
                <span className="ml-auto font-mono text-[11px] text-[var(--color-foreground-subtle)]">
                  {parameterSummary}
                </span>
              </Button>
              {paramsOpen ? (
                <div className="mt-2 rounded-md border border-[var(--color-border)] p-3">
                  <PlaygroundParamsPanel
                    config={config}
                    disabled={running}
                    protocols={protocolOptions}
                    onPatch={(patch) => playground.updateConfig(patch)}
                    onSetNumber={(key, value) => playground.setNumber(key, value)}
                    onSetSeed={(value) => playground.setSeed(value)}
                    onToggleParam={(key, enabled) => playground.toggleParam(key, enabled)}
                  />
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-[var(--color-foreground-secondary)]">系统提示词</p>
              <textarea
                value={config.systemPrompt}
                onChange={(event) => playground.updateConfig({ systemPrompt: event.target.value })}
                placeholder="留空则不发送"
                rows={3}
                disabled={running}
                className="block w-full resize-y rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] px-2.5 py-2 text-xs leading-5 text-[var(--color-foreground)] outline-none focus-visible:border-[var(--color-accent)] disabled:cursor-not-allowed"
              />
            </div>

            <PlaygroundImagesField
              images={images}
              disabled={disabled}
              onAdd={playground.addImage}
              onRemove={playground.removeImage}
              onClear={playground.clearImages}
            />

            <div className="mt-auto space-y-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] px-2.5 py-2 text-[11px] leading-5 text-[var(--color-foreground-muted)]">
              <p className="flex items-start gap-1.5">
                <Info className="mt-0.5 size-3.5 shrink-0 text-[var(--color-accent)]" />
                试跑使用你自己的 API Key 直连网关，请求会真实计入配额、写入请求日志，与客户端调用完全一致。
              </p>
              <p className="font-mono text-[var(--color-foreground-subtle)]">POST {PLAYGROUND_ENDPOINT[config.protocol]}</p>
            </div>
          </CardContent>
        </Card>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {notice ? (
            <div
              className={
                notice.tone === "error"
                  ? "flex items-start gap-2 rounded-md border border-[var(--color-destructive-border)] bg-[var(--color-destructive-muted)] px-3 py-2 text-xs text-[var(--color-destructive)]"
                  : "flex items-start gap-2 rounded-md border border-[var(--color-accent)]/25 bg-[var(--color-accent-muted)] px-3 py-2 text-xs text-[var(--color-accent)]"
              }
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="flex-1 break-words">{notice.message}</span>
              <button type="button" aria-label="关闭提示" className="cursor-pointer" onClick={() => playground.setNotice(null)}>
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}

          <div
            ref={scrollRef}
            className="min-h-[24rem] flex-1 overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-4 lg:min-h-0"
          >
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-4 py-10 text-center">
                <div className="flex size-12 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-surface-hover)] text-[var(--color-accent)]">
                  <MessagesSquare className="size-5" />
                </div>
                <div>
                  <p className="text-sm font-medium text-[var(--color-foreground)]">选一个模型，问第一句</p>
                  <p className="mt-1 text-xs text-[var(--color-foreground-muted)]">回复会走网关的真实模型路由，用量与延迟与客户端一致。</p>
                </div>
                <div className="flex flex-wrap justify-center gap-1.5">
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => playground.setDraft(suggestion)}
                      className="cursor-pointer rounded-md border border-[var(--color-border)] px-2.5 py-1.5 text-xs text-[var(--color-foreground-muted)] transition-colors hover:border-[var(--color-accent)]/40 hover:text-[var(--color-foreground)]"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <PlaygroundMessages
                messages={messages}
                running={running}
                onRetry={playground.retryLast}
                onEdit={playground.editLastUser}
              />
            )}
          </div>

          <PlaygroundComposer
            draft={draft}
            running={running}
            disabled={modelsLoading}
            endpoint={PLAYGROUND_ENDPOINT[config.protocol]}
            model={config.model}
            onDraftChange={playground.setDraft}
            onSend={playground.send}
            onStop={playground.stop}
            onPasteImage={pasteImage}
            onToggleRequestPreview={() => setRequestOpen((open) => !open)}
          />

          {requestOpen ? (
            <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-elevated)]">
              <div className="flex items-center justify-between border-b border-[var(--color-border)] px-3 py-2">
                <p className="text-xs font-medium text-[var(--color-foreground-muted)]">
                  请求体预览 <span className="text-[var(--color-foreground-subtle)]">（下一轮的完整上下文）</span>
                </p>
                <Button variant="ghost" size="sm" className="h-6 w-6 px-0" onClick={() => setRequestOpen(false)}>
                  <X className="size-3.5" />
                  <span className="sr-only">关闭</span>
                </Button>
              </div>
              <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-[11px] leading-5 text-[var(--color-foreground-secondary)]">
                {requestPreview}
              </pre>
              {rawEvents.length > 0 ? (
                <div className="border-t border-[var(--color-border)] px-3 py-2">
                  <p className="text-xs font-medium text-[var(--color-foreground-muted)]">SSE 事件（{rawEvents.length}）</p>
                  <pre className="mt-1 max-h-40 overflow-auto font-mono text-[11px] leading-5 text-[var(--color-foreground-subtle)]">
                    {rawEvents.slice(-12).join("\n")}
                  </pre>
                </div>
              ) : null}
              <div className="border-t border-[var(--color-border)] px-3 py-2">
                <PlaygroundReplayPanel model={config.model} keyId={key?.source === "standing" ? key.key_id : null} />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </DashboardShell>
  );
}
