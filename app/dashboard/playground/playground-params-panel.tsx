"use client";

import { PLAYGROUND_NUMERIC_LIMITS, type PlaygroundConfig, type PlaygroundProtocol } from "./playground-model";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/shared/utils";

const PROTOCOL_HINT: Record<PlaygroundProtocol, string> = {
  chat_completions: "OpenAI Chat Completions，最通用的对话协议。",
  responses: "OpenAI Responses，支持输出项与推理摘要。",
  anthropic_messages: "Anthropic Messages，Claude 系列原生协议。",
};

function SliderRow({
  id,
  label,
  hint,
  value,
  min,
  max,
  step,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className={cn("space-y-1.5", disabled && "opacity-60")}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-[var(--color-foreground-secondary)]" title={hint}>
          {label}
        </label>
        <span className="font-mono text-xs tabular-nums text-[var(--color-foreground)]">{value}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--color-border-hover)] accent-[var(--color-accent)] disabled:cursor-not-allowed"
        style={{
          background: `linear-gradient(to right, var(--color-accent) ${((value - min) / (max - min)) * 100}%, var(--color-border-hover) ${((value - min) / (max - min)) * 100}%)`,
        }}
      />
    </div>
  );
}

export function PlaygroundParamsPanel({
  config,
  disabled,
  protocols,
  onPatch,
}: {
  config: PlaygroundConfig;
  disabled: boolean;
  protocols: PlaygroundProtocol[];
  onPatch: (patch: Partial<PlaygroundConfig>) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-[var(--color-foreground-secondary)]">协议</p>
        <div className="grid grid-cols-3 gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-1">
          {protocols.map((protocol) => (
            <button
              key={protocol}
              type="button"
              disabled={disabled}
              onClick={() => onPatch({ protocol })}
              title={PROTOCOL_HINT[protocol]}
              className={cn(
                "cursor-pointer rounded px-1 py-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed",
                config.protocol === protocol
                  ? "bg-[var(--color-accent)] text-[var(--color-accent-foreground)]"
                  : "text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)]",
              )}
            >
              {protocol === "chat_completions" ? "Chat" : protocol === "responses" ? "Responses" : "Messages"}
            </button>
          ))}
        </div>
      </div>

      <SliderRow
        id="pg-temperature"
        label="Temperature"
        hint="越高越发散，0 接近确定性输出"
        value={config.temperature}
        min={PLAYGROUND_NUMERIC_LIMITS.temperature.min}
        max={PLAYGROUND_NUMERIC_LIMITS.temperature.max}
        step={PLAYGROUND_NUMERIC_LIMITS.temperature.step}
        disabled={disabled}
        onChange={(value) => onPatch({ temperature: value })}
      />
      <SliderRow
        id="pg-top-p"
        label="Top P"
        hint="核采样：只从累计概率 top_p 的词里选"
        value={config.topP}
        min={PLAYGROUND_NUMERIC_LIMITS.topP.min}
        max={PLAYGROUND_NUMERIC_LIMITS.topP.max}
        step={PLAYGROUND_NUMERIC_LIMITS.topP.step}
        disabled={disabled}
        onChange={(value) => onPatch({ topP: value })}
      />

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label htmlFor="pg-max-tokens" className="text-xs font-medium text-[var(--color-foreground-secondary)]">
            最大输出
          </label>
          <Input
            id="pg-max-tokens"
            type="number"
            className="h-8 font-mono text-xs"
            min={PLAYGROUND_NUMERIC_LIMITS.maxTokens.min}
            max={PLAYGROUND_NUMERIC_LIMITS.maxTokens.max}
            value={config.maxTokens}
            disabled={disabled}
            onChange={(event) => onPatch({ maxTokens: Number(event.target.value) })}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="pg-seed" className="text-xs font-medium text-[var(--color-foreground-secondary)]">
            Seed
          </label>
          <Input
            id="pg-seed"
            className="h-8 font-mono text-xs"
            placeholder="留空不固定"
            value={config.seed}
            disabled={disabled}
            onChange={(event) => onPatch({ seed: event.target.value })}
          />
        </div>
      </div>

      <div className="flex items-center justify-between rounded-md border border-[var(--color-border)] px-2.5 py-2">
        <div>
          <p className="text-xs font-medium text-[var(--color-foreground-secondary)]">流式输出</p>
          <p className="text-[11px] text-[var(--color-foreground-subtle)]">关闭后等整段回复返回再展示</p>
        </div>
        <Switch
          checked={config.stream}
          disabled={disabled}
          onCheckedChange={(checked) => onPatch({ stream: checked })}
          aria-label="流式输出"
        />
      </div>
    </div>
  );
}
