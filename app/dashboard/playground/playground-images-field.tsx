"use client";

import { ImagePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function PlaygroundImagesField({
  images,
  disabled,
  onAdd,
  onRemove,
  onClear,
}: {
  images: string[];
  disabled: boolean;
  onAdd: (url: string) => void;
  onRemove: (index: number) => void;
  onClear: () => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-[var(--color-foreground-muted)]">
          附图 <span className="text-[var(--color-foreground-subtle)]">（每条消息最多 6 张）</span>
        </p>
        {images.length > 0 ? (
          <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={onClear} disabled={disabled}>
            清空
          </Button>
        ) : null}
      </div>

      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((image, index) => (
            <div
              key={`${index}-${image.slice(-12)}`}
              className="group relative size-16 overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-surface-hover)]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image} alt={`附图 ${index + 1}`} className="size-full object-cover" />
              <button
                type="button"
                aria-label={`移除附图 ${index + 1}`}
                onClick={() => onRemove(index)}
                disabled={disabled}
                className="absolute right-0.5 top-0.5 cursor-pointer rounded-full bg-[var(--color-bg)]/85 p-0.5 text-[var(--color-foreground-muted)] transition-colors hover:text-[var(--color-destructive)] disabled:cursor-not-allowed"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="flex items-center gap-1.5">
        <ImagePlus className="size-4 shrink-0 text-[var(--color-foreground-subtle)]" />
        <Input
          placeholder="粘贴图片地址后回车，或直接粘贴截图"
          className="h-8 text-xs"
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            onAdd(event.currentTarget.value);
            event.currentTarget.value = "";
          }}
        />
      </div>
    </div>
  );
}
