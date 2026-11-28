"use client";

import type { FormEvent } from "react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ModelDraftCard } from "./model-draft-card";
import { ChannelQuotaFields } from "./channel-quota-fields";
import { UaRestrictionsEditor, type UaRestrictionRuleDraft, rulesToJson, jsonToRules } from "@/components/ua-restrictions-editor";
import { TimeWindowEditor } from "@/components/time-window-editor";
import { MultiplierScheduleFields } from "@/app/dashboard/multiplier-schedule-fields";
import {
  protocolOptions,
  type ChannelForm,
  type ChannelModelDraft,
  type Protocol,
} from "./channel-model";

export function ChannelDrawer({
  open,
  editingId,
  form,
  modelDrafts,
  probingModels,
  onOpenModelsDev,
  modelsDevLoading = false,
  periodQuotaEnabled,
  canViewApiKey = true,
  canManagePrivacy = true,
  hasStoredApiKey = false,
  storedApiKeyMask = "",
  revealingApiKey = false,
  onRevealApiKey,
  onClearStoredApiKey,
  dismissBlocked = false,
  onOpenChange,
  onSubmit,
  onFormChange,
  onSupportedProtocolsChange,
  onProbeModels,
  onAddModelDraft,
  onRemoveModelDraft,
  onUpdateModelDraft,
  onImportModelDrafts,
}: {
  open: boolean;
  editingId: number | null;
  form: ChannelForm;
  modelDrafts: ChannelModelDraft[];
  probingModels: boolean;
  onOpenModelsDev?: () => void;
  modelsDevLoading?: boolean;
  periodQuotaEnabled: boolean;
  canViewApiKey?: boolean;
  canManagePrivacy?: boolean;
  hasStoredApiKey?: boolean;
  storedApiKeyMask?: string;
  revealingApiKey?: boolean;
  onRevealApiKey?: () => void;
  onClearStoredApiKey: () => void;
  dismissBlocked?: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (event: FormEvent) => void;
  onFormChange: (patch: Partial<ChannelForm>) => void;
  onSupportedProtocolsChange: (protocols: Protocol[]) => void;
  onProbeModels: () => void;
  onAddModelDraft: (protocols: Protocol[]) => void;
  onRemoveModelDraft: (index: number) => void;
  onUpdateModelDraft: (index: number, patch: Partial<ChannelModelDraft>) => void;
  onImportModelDrafts: (names: string[], protocols: Protocol[]) => void;
}) {
  const [confirmClearKeyOpen, setConfirmClearKeyOpen] = useState(false);
  const canClearStoredKey = editingId !== null && canViewApiKey && hasStoredApiKey;
  // 与接口一致：非添加人不能修改私有渠道的上游地址与代理
  const addressLocked = editingId !== null && !canViewApiKey;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="sm:max-w-2xl"
        onInteractOutside={(event) => {
          if (dismissBlocked) event.preventDefault();
        }}
      >
        <SheetHeader>
          <SheetTitle>{editingId === null ? "新增接口渠道" : `编辑渠道 #${editingId}`}</SheetTitle>
          <SheetDescription>配置渠道名称、Base URL、API Key、超时与默认模型草稿。</SheetDescription>
        </SheetHeader>
        <form onSubmit={onSubmit} className="mt-4 min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <Label>渠道名称</Label>
              <Input value={form.name} onChange={(e) => onFormChange({ name: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label>权重</Label>
              <Input type="number" min={1} value={form.weight} onChange={(e) => onFormChange({ weight: Number(e.target.value) || 1 })} />
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>Base URL</Label>
              <Input
                value={form.base_url}
                disabled={addressLocked}
                onChange={(e) => onFormChange({ base_url: e.target.value })}
              />
              {addressLocked ? (
                <p className="text-xs text-[var(--color-foreground-muted)]">
                  该渠道的 API Key 仅添加人可见，仅添加人可修改上游地址与代理。
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label>超时(秒)</Label>
              <Input type="number" min={1} value={form.timeout} onChange={(e) => onFormChange({ timeout: Number(e.target.value) || 60 })} />
            </div>
            <div className="space-y-2">
              <Label>最大并发</Label>
              <Input type="number" min={1} value={form.max_concurrency} onChange={(e) => onFormChange({ max_concurrency: Number(e.target.value) || 1 })} />
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>支持协议</Label>
              <div className="grid gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-hover)] p-4 md:grid-cols-2">
                {protocolOptions.map((option) => {
                  const checked = form.supported_protocols.includes(option.value);
                  return (
                    <label key={option.value} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--color-border)] px-3 py-2">
                      <span className="text-sm text-[var(--color-foreground)]">{option.label}</span>
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(next) => {
                          const enabled = next === true;
                          const current = form.supported_protocols;
                          const protocols = enabled
                            ? [...new Set([...current, option.value])]
                            : current.filter((item) => item !== option.value);
                          onSupportedProtocolsChange(protocols.length > 0 ? protocols : [option.value]);
                        }}
                      />
                    </label>
                  );
                })}
              </div>
              {form.supported_protocols.length > 1 && (
                <p className="text-xs text-[var(--color-foreground-muted)]">
                  勾选多种协议后，模型可选择这些协议进行透传，当入站请求协议匹配时将直接透传，无需协议转换。
                </p>
              )}
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>API Key</Label>
              {editingId !== null && !canViewApiKey ? (
                <Input disabled placeholder="仅添加人可见" />
              ) : (
                <div className="flex items-center gap-2">
                  <Input
                    placeholder={hasStoredApiKey ? "留空表示不修改已保存的密钥" : "填写上游 API Key"}
                    value={form.api_key}
                    onChange={(e) => onFormChange({ api_key: e.target.value })}
                  />
                  {editingId !== null && hasStoredApiKey && canViewApiKey ? (
                    <Button type="button" variant="outline" size="sm" disabled={revealingApiKey} onClick={onRevealApiKey}>
                      {revealingApiKey ? "读取中" : "显示明文"}
                    </Button>
                  ) : null}
                  {canClearStoredKey ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setConfirmClearKeyOpen(true)}>
                      清空
                    </Button>
                  ) : null}
                </div>
              )}
              {editingId !== null && hasStoredApiKey && canViewApiKey ? (
                <p className="text-xs text-[var(--color-foreground-muted)]">
                  已保存密钥{storedApiKeyMask ? `（${storedApiKeyMask}）` : ""}。留空则保留原密钥，填写新值则覆盖，点「显示明文」可取回完整密钥。
                </p>
              ) : null}
              <Label className="flex items-center gap-2">
                <Checkbox
                  checked={form.api_key_private}
                  disabled={editingId !== null && !canManagePrivacy}
                  onCheckedChange={(next) => onFormChange({ api_key_private: next === true })}
                />
                仅添加人可见
              </Label>
              <p className="text-xs text-[var(--color-foreground-muted)]">
                勾选后该渠道的 API Key 仅添加人可见和修改，其他管理员看不到。无添加人的渠道勾选后，当前操作者将成为添加人；仅添加人可取消勾选。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>上游 User-Agent</Label>
              <Input
                placeholder="留空则透传客户端 UA 或使用协议默认值"
                value={form.user_agent}
                onChange={(e) => onFormChange({ user_agent: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                配置后该渠道请求固定使用此 User-Agent；留空时沿用当前透传和默认策略。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>代理地址</Label>
              <Input
                placeholder="留空直连上游"
                value={form.proxy_url}
                disabled={addressLocked}
                onChange={(e) => onFormChange({ proxy_url: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                留空直连；支持 http:// 或 https:// 代理地址。
              </p>
            </div>
            <div className="space-y-2">
              <Label>分组</Label>
              <Input
                placeholder="留空表示未分组"
                maxLength={64}
                value={form.group_name}
                onChange={(e) => onFormChange({ group_name: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                仅用于渠道列表组织，不参与请求路由。最长 64 字符，保存时去掉首尾空白。
              </p>
            </div>
            <div className="space-y-2">
              <Label>触发换渠道的状态码</Label>
              <Input
                placeholder="留空沿用全局默认"
                value={form.retry_status_codes}
                onChange={(e) => onFormChange({ retry_status_codes: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                用逗号分隔，支持 400-599。上游返回这些状态码时改用同别名的其他渠道，并计入熔断。留空表示沿用系统设置里的全局默认（401、402、403、429 与全部 5xx）。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>自定义 Header</Label>
              <textarea
                className="min-h-20 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-ring)] disabled:opacity-50"
                placeholder={"每行一条，例如：\nX-Org-Id: team-a"}
                value={form.custom_headers}
                disabled={addressLocked}
                onChange={(e) => onFormChange({ custom_headers: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                附加到该渠道所有上游请求（含模型测试与模型列表探测），透传路径下会覆盖客户端的同名 Header。
                最多 20 对；Authorization、Content-Type、Host、Cookie 等由网关托管的 Header 不允许配置。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>请求头映射</Label>
              <textarea
                className="min-h-16 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-ring)] disabled:opacity-50"
                placeholder={"每行一条，例如：\nx-session-id: X-Opencode-Session"}
                value={form.header_mappings}
                disabled={addressLocked}
                onChange={(e) => onFormChange({ header_mappings: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                把客户端请求头改名后发往上游，值取自客户端：客户端没带源头、或源头值为空的请求不会下发目标头。
                每行「源: 目标」，最多 10 项，两端至少一端需带连字符（防止源与目标写反）；
                目标不能是 Authorization、Content-Type 等网关托管 Header，也不能是 X-Forwarded-For 这类转发链元数据。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>剔除请求体字段</Label>
              <textarea
                className="min-h-16 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-ring)] disabled:opacity-50"
                placeholder={"每行一个顶层字段名，例如：\nmetadata"}
                value={form.request_body_omit}
                onChange={(e) => onFormChange({ request_body_omit: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                发往该渠道上游前从请求体中删除这些顶层字段，适用于部分上游不支持特定字段（如智谱不接受 metadata）的场景。
                每行一个字段名，仅允许字母、数字与下划线，最多 16 项、单个最长 64 字符；留空则不剔除。
                model、messages 等承载请求语义的字段不允许剔除。other 通用转发路径不经过该处理。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label className="flex items-center gap-2">
                <Checkbox
                  checked={form.force_include_usage}
                  onCheckedChange={(next) => onFormChange({ force_include_usage: next === true })}
                />
                强制注入 include_usage
              </Label>
              <p className="text-xs text-[var(--color-foreground-muted)]">
                开启后该渠道请求向上游注入 stream_options.include_usage，部分上游（如微软）不支持此参数时请关闭。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label className="flex items-center gap-2">
                <Checkbox
                  checked={form.auto_sync_models}
                  onCheckedChange={(next) => onFormChange({ auto_sync_models: next === true })}
                />
                参与定时同步
              </Label>
              <p className="text-xs text-[var(--color-foreground-muted)]">
                开启后，系统设置里的「上游模型定时同步」会按设定间隔拉取该渠道上游 /models，自动创建本地缺失的模型（别名与真实模型同名），并写入开启「自动接收新模型」的用户组白名单。未开启或渠道禁用时不会自动同步。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>自动同步排除模型</Label>
              <textarea
                className="min-h-16 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-foreground)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-ring)] disabled:opacity-50"
                placeholder={"每行一个上游模型 ID，例如：\ntext-embedding-*"}
                value={form.auto_sync_exclude}
                onChange={(e) => onFormChange({ auto_sync_exclude: e.target.value })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                命中的上游模型不会被同步创建（定时任务、单渠道/批量同步与「立即同步一次」都会跳过）；支持 * 通配、忽略大小写，最多 50 条、单条最长 255 字符；留空表示不排除。「上游模型」选择器与模型管理不受影响，仍可手动添加。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>User-Agent 限制</Label>
              <UaRestrictionsEditor
                rules={jsonToRules(form.ua_restrictions)}
                onChange={(rules: UaRestrictionRuleDraft[]) => onFormChange({ ua_restrictions: rulesToJson(rules) })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                配置后仅匹配规则的客户端可访问该渠道；留空则不限制。优先级低于全站限制。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>过期时间</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="datetime-local"
                  className="flex-1"
                  value={form.expires_at}
                  onChange={(e) => onFormChange({ expires_at: e.target.value })}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onFormChange({ expires_at: "" })}
                  disabled={!form.expires_at}
                >
                  清除
                </Button>
              </div>
              <p className="text-xs text-[var(--color-foreground-muted)]">
                留空表示永不过期。到达该时间后渠道将自动不可用；管理员对任一渠道操作后，过期的渠道会被彻底禁用并级联禁用其模型。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <Label>限制时段</Label>
              {form.time_restrictions_broken ? (
                <div className="space-y-2 rounded-lg border border-[var(--color-destructive)]/40 p-3">
                  <p className="text-xs text-[var(--color-destructive)]">
                    保存的时段配置无法解析，该渠道当前对所有请求不可用。重新填写时段后保存即可恢复。
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onFormChange({ time_restrictions_broken: false })}
                  >
                    取消限制（清空时段）
                  </Button>
                </div>
              ) : null}
              <TimeWindowEditor
                windows={form.time_restrictions}
                timeZone={form.time_restrictions_time_zone}
                onChange={(windows, timeZone) => onFormChange({
                  time_restrictions: windows,
                  time_restrictions_time_zone: timeZone,
                })}
              />
              <p className="text-xs text-[var(--color-foreground-muted)]">
                配置后渠道仅在这些时段内可用。留空则不限制。
              </p>
            </div>
            <div className="space-y-2 md:col-span-2">
              <MultiplierScheduleFields
                drafts={form.multiplier_schedules}
                onChange={(drafts) => onFormChange({ multiplier_schedules: drafts })}
                baseTokenMultiplier={null}
                baseRequestMultiplier={null}
                hint="渠道档对下属全部模型生效，用于整条渠道统一定价；模型自己也配了分时档位时以模型为准（渠道档只补模型留空的维度），需要单个模型差异化时在模型侧配置。"
              />
            </div>
          </div>

          <ChannelQuotaFields
            form={form}
            periodQuotaEnabled={periodQuotaEnabled}
            onChange={onFormChange}
          />

          {editingId === null ? (
            <ModelDraftCard
              title="初始模型列表"
              description="填写客户端模型名与上游真实模型名，支持 * 作为兜底模型。"
              protocols={form.supported_protocols}
              drafts={modelDrafts}
              probing={probingModels}
              onProbe={onProbeModels}
              onAddDraft={onAddModelDraft}
              onRemoveDraft={onRemoveModelDraft}
              onUpdateDraft={onUpdateModelDraft}
              onImportDrafts={onImportModelDrafts}
              onOpenModelsDev={onOpenModelsDev}
              modelsDevLoading={modelsDevLoading}
              showAdvancedFields={false}
            />
          ) : null}

          <SheetFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>取消</Button>
            <Button type="submit">{editingId === null ? "创建" : "保存"}</Button>
          </SheetFooter>
        </form>

        <AlertDialog open={confirmClearKeyOpen} onOpenChange={setConfirmClearKeyOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>清空该渠道的 API Key？</AlertDialogTitle>
              <AlertDialogDescription>
                将清空服务端已保存的密钥，清空后该渠道会立即无法访问上游，直到重新填写密钥。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>取消</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setConfirmClearKeyOpen(false);
                  onFormChange({ api_key: "" });
                  onClearStoredApiKey();
                }}
              >
                确认清空
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
