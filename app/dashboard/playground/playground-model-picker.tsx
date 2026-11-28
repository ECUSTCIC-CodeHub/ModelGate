"use client";

import { useMemo, useState } from "react";
import { ChevronDown, KeyRound, Search, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/shared/utils";
import type { PlaygroundKey, PlaygroundModel } from "./playground-model";

function maskKey(key: string) {
  // sk-gw- 前缀人人一样，短密钥露前 4 位等于没遮
  return key.length > 14 ? `${key.slice(0, 10)}...${key.slice(-4)}` : `${key.slice(0, 6)}...`;
}

export function PlaygroundModelPicker({
  models,
  value,
  loading,
  disabled,
  onChange,
}: {
  models: PlaygroundModel[];
  value: string;
  loading: boolean;
  disabled: boolean;
  onChange: (model: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return models;
    return models.filter((model) => model.id.toLowerCase().includes(keyword));
  }, [models, query]);

  const selected = models.find((model) => model.id === value) ?? null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || loading}
          className="flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] px-3 text-left transition-colors hover:border-[var(--color-border-hover)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="min-w-0 truncate font-mono text-sm text-[var(--color-foreground)]">
            {loading ? "加载模型中…" : value || "选择模型"}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {selected?.supports_vision ? <Badge variant="secondary">识图</Badge> : null}
            <ChevronDown className="size-4 text-[var(--color-foreground-subtle)]" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(22rem,calc(100vw-2rem))] p-0" align="start">
        <div className="border-b border-[var(--color-border)] p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--color-foreground-subtle)]" />
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索模型 ID"
              className="h-8 pl-7 font-mono text-xs"
            />
          </div>
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-[var(--color-foreground-subtle)]">
              {models.length === 0 ? "当前账号没有可对话的模型" : "没有匹配的模型"}
            </p>
          ) : (
            filtered.map((model) => (
              <button
                key={model.id}
                type="button"
                onClick={() => {
                  onChange(model.id);
                  setQuery("");
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors hover:bg-[var(--color-popover-hover)]",
                  model.id === value ? "bg-[var(--color-accent-muted)] text-[var(--color-accent)]" : "text-[var(--color-foreground)]",
                )}
              >
                <span className="truncate">{model.id}</span>
                {model.supports_vision ? <span className="shrink-0 text-[10px] text-[var(--color-foreground-subtle)]">识图</span> : null}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function PlaygroundKeyStatus({ keyInfo, loading }: { keyInfo: PlaygroundKey | null; loading: boolean }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)] px-2.5 py-2 text-xs">
      <KeyRound className={cn("size-3.5 shrink-0", keyInfo ? "text-[var(--color-accent)]" : "text-[var(--color-foreground-subtle)]")} />
      {loading ? (
        <span className="text-[var(--color-foreground-muted)]">读取试跑密钥…</span>
      ) : keyInfo ? (
        <span className="min-w-0 truncate text-[var(--color-foreground-secondary)]">
          <span className="font-mono">{maskKey(keyInfo.key)}</span>
          {keyInfo.name ? <span className="text-[var(--color-foreground-subtle)]"> · {keyInfo.name}</span> : null}
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1 text-[var(--color-destructive)]">
          <TriangleAlert className="size-3.5 shrink-0" />
          没有可用 Key
        </span>
      )}
    </div>
  );
}
