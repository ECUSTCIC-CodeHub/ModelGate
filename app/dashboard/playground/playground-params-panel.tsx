"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/shared/utils";
import {
  PLAYGROUND_NUMERIC_LIMITS,
  PLAYGROUND_PARAM_FIELDS,
  PLAYGROUND_PARAM_SUPPORT,
  type PlaygroundConfig,
  type PlaygroundDraftKey,
  type PlaygroundProtocol,
  type PlaygroundToggleKey,
} from "./playground-model";

const PROTOCOL_HINT: Record<PlaygroundProtocol, string> = {
  chat_completions: "OpenAI Chat Completions，最通用的对话协议。",
  responses: "OpenAI Responses，支持输出项与推理摘要。",
  anthropic_messages: "Anthropic Messages，Claude 系列原生协议。",
};

const PARAM_HINT: Record<PlaygroundToggleKey, string> = {
  temperature: "越高越发散，0 接近确定性输出；不开启则由上游默认策略决定",
  topP: "核采样：只从累计概率 top_p 的词里选，通常与 Temperature 取其一",
  frequencyPenalty: "越高越少重复用词，负数则鼓励复用",
  presencePenalty: "越高越鼓励提到新话题，负数则倾向已提过的内容",
  maxTokens: "回复的 token 上限；不开启则由模型自身上限决定",
  seed: "相同种子与相同参数在部分上游上能复现同一结果",
};

function ParamRow({
  id,
  label,
  hint,
  enabled,
  supported,
  disabled,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  enabled: boolean;
  supported: boolean;
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", !enabled && "opacity-70")}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${id}-input`} className="text-xs font-medium text-[var(--color-foreground-secondary)]" title={hint}>
          {label}
        </label>
        <div className="flex items-center gap-2">
          {!supported ? (
            <span className="text-[10px] text-[var(--color-foreground-subtle)]" title="该协议没有此项语义，开启也不会下发">
              当前协议不生效
            </span>
          ) : null}
          <Switch
            checked={enabled}
            disabled={disabled}
            onCheckedChange={onToggle}
            aria-label={`启用 ${label}`}
          />
        </div>
      </div>
      {children}
    </div>
  );
}

// 数字框只在失焦或回车时提交。这里只钳区间、不按步长吸附：
// 滑杆的 step 是为了好拖，不代表输入框只能填步长的整数倍（0.75 这种值必须能打进去）。
// 允许负号的字段（惩罚项）不能只放行 \d，否则 -0.5 会被当成非法输入直接吞掉。
function NumberField({
  id,
  label,
  value,
  min,
  max,
  integer,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  integer: boolean;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  // 收口浮点尾巴（0.30000000000000004），但保留用户输入的所有有效小数位
  const format = (num: number) => String(Number(num.toFixed(6)));
  const [text, setText] = useState(() => format(value));
  const [lastValue, setLastValue] = useState(value);
  // 外部值变了（滑杆拖动、开关恢复草稿）要同步到输入框：
  // 用渲染期比对而不是 effect，省掉一次先渲染旧值再回填的闪烁
  if (lastValue !== value && Number.isFinite(value)) {
    setLastValue(value);
    setText(format(value));
  }

  function commit() {
    const raw = text.trim();
    const pattern = min < 0 ? /^-?\d*\.?\d*$/ : /^\d*\.?\d*$/;
    const parsed = Number(raw);
    if (raw === "" || raw === "-" || !pattern.test(raw) || !Number.isFinite(parsed)) {
      reset();
      return;
    }
    // 超出区间不静默改写：恢复原值，由用户自己决定填什么，避免 0 被悄悄变成 1
    if (parsed < min || parsed > max) {
      reset();
      return;
    }
    // 整数字段（Max Tokens）不接受小数：取整同样是静默改写，宁可回退让用户重填
    if (integer && !Number.isInteger(parsed)) {
      reset();
      return;
    }
    const next = integer ? parsed : Number(parsed.toFixed(6));
    setLastValue(next);
    setText(format(next));
    onChange(next);
  }

  // 恢复原值，同时把 lastValue 对齐，避免下一次外部写入同值时输入框还留着脏文本
  function reset() {
    setLastValue(value);
    setText(format(value));
  }

  return (
    <Input
      id={id}
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      aria-label={`${label} 数值`}
      className="h-7 w-[4.5rem] shrink-0 font-mono text-xs tabular-nums"
      value={text}
      disabled={disabled}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

function NumberSlider({
  id,
  label,
  value,
  min,
  max,
  step,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        id={`${id}-range`}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={`${label} 滑杆`}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-[var(--color-border-hover)] accent-[var(--color-accent)] disabled:cursor-not-allowed"
        style={{
          background: `linear-gradient(to right, var(--color-accent) ${((value - min) / (max - min)) * 100}%, var(--color-border-hover) ${((value - min) / (max - min)) * 100}%)`,
        }}
      />
      <NumberField
        id={`${id}-input`}
        label={label}
        value={value}
        min={min}
        max={max}
        integer={step >= 1}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}

export function PlaygroundParamsPanel({
  config,
  disabled,
  protocols,
  onPatch,
  onSetNumber,
  onSetSeed,
  onToggleParam,
}: {
  config: PlaygroundConfig;
  disabled: boolean;
  protocols: PlaygroundProtocol[];
  onPatch: (patch: Partial<PlaygroundConfig>) => void;
  onSetNumber: (key: PlaygroundDraftKey, value: number) => void;
  onSetSeed: (value: string) => void;
  onToggleParam: (key: PlaygroundToggleKey, enabled: boolean) => void;
}) {
  const protocol = config.protocol;

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-[var(--color-foreground-secondary)]">协议</p>
        <div
          className="grid gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-1"
          style={{ gridTemplateColumns: `repeat(${protocols.length}, minmax(0, 1fr))` }}
        >
          {protocols.map((item) => (
            <button
              key={item}
              type="button"
              disabled={disabled}
              onClick={() => onPatch({ protocol: item })}
              title={PROTOCOL_HINT[item]}
              className={cn(
                "cursor-pointer rounded px-1 py-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed",
                config.protocol === item
                  ? "bg-[var(--color-accent)] text-[var(--color-accent-foreground)]"
                  : "text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)]",
              )}
            >
              {item === "chat_completions" ? "Chat" : item === "responses" ? "Responses" : "Messages"}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-[var(--color-foreground-subtle)]">
          下面的采样参数默认全部关闭，请求体里不会出现这些字段。
        </p>
      </div>

      {PLAYGROUND_PARAM_FIELDS.map((field) => {
        const supported = PLAYGROUND_PARAM_SUPPORT[field.key][protocol];
        const enabled = config[field.key] !== null;
        const draft = config[field.draftKey];
        const limit = PLAYGROUND_NUMERIC_LIMITS[field.key];
        const inputDisabled = disabled || !enabled;
        return (
          <ParamRow
            key={field.key}
            id={`pg-${field.key}`}
            label={field.label}
            hint={PARAM_HINT[field.key]}
            enabled={enabled}
            supported={supported}
            disabled={disabled}
            onToggle={(next) => onToggleParam(field.key, next)}
          >
            {field.key === "maxTokens" ? (
              <NumberField
                id={`pg-${field.key}-input`}
                label={field.label}
                value={draft}
                min={limit.min}
                max={limit.max}
                integer={limit.step >= 1}
                disabled={inputDisabled}
                onChange={(value) => onSetNumber(field.draftKey, value)}
              />
            ) : (
              <NumberSlider
                id={`pg-${field.key}`}
                label={field.label}
                value={draft}
                min={limit.min}
                max={limit.max}
                step={limit.step}
                disabled={inputDisabled}
                onChange={(value) => onSetNumber(field.draftKey, value)}
              />
            )}
          </ParamRow>
        );
      })}

      <ParamRow
        id="pg-seed"
        label="Seed"
        hint={PARAM_HINT.seed}
        enabled={config.seed !== ""}
        supported={PLAYGROUND_PARAM_SUPPORT.seed[protocol]}
        disabled={disabled}
        onToggle={(next) => onToggleParam("seed", next)}
      >
        <Input
          id="pg-seed-input"
          className="h-8 font-mono text-xs"
          inputMode="numeric"
          placeholder="整数，用于复现同一结果"
          value={config.seed}
          disabled={disabled || config.seed === ""}
          onChange={(event) => onSetSeed(event.target.value)}
        />
      </ParamRow>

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
