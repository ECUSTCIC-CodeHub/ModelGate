"use client";

import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { authedFetch } from "@/lib/auth/client-auth";
import { modelGateFeatures } from "@/lib/core/features";
import { getApiMessage } from "@/lib/shared/api-message";
import {
  REQUEST_BODY_OMIT_FIELD_NAME_MAX_LENGTH,
  REQUEST_BODY_OMIT_MAX_ENTRIES,
  formatRequestBodyOmitInput,
  parseRequestBodyOmitInput,
} from "@/lib/gateway/request-body-omit";
import {
  AUTO_SYNC_EXCLUDE_MAX_ENTRIES,
  AUTO_SYNC_EXCLUDE_MAX_LENGTH,
  formatAutoSyncExcludeInput,
  parseAutoSyncExcludeInput,
} from "@/lib/gateway/channel-sync-exclude";
import {
  initialChannelForm,
  initialModelDraft,
  initialModelForm,
  parseSupportedProtocols,
  type Channel,
  type ChannelForm,
  type ChannelModelDraft,
  type ModelForm,
  type ModelRow,
  type ModelWithChannel,
  type Protocol,
  formatRetryStatusCodesInput,
} from "./channel-model";
import { parsePeriodCycles } from "@/lib/gateway/period-cycles";
import { normalizeChannelQuotaMode } from "@/lib/gateway/quota-mode";
import { normalizeRetryStatusCodes } from "@/lib/gateway/upstream-error";
import type { HeaderMapping } from "@/lib/gateway/custom-headers";
import { parseMultiplierSchedules } from "@/lib/gateway/multiplier-schedule";
import { cyclesToDrafts, draftsToPayload } from "@/app/dashboard/period-cycle-fields";
import { scheduleDraftsToPayload, schedulesToDrafts } from "@/lib/shared/multiplier-schedule-tz";
import { describeTimeRestrictions } from "@/lib/gateway/channel-time";
import { parseTimeWindows, serializeTimeWindows } from "@/lib/shared/time-window";
import { browserTimeZone } from "@/lib/shared/timezone";
import { useChannelRecords } from "./use-channel-records";
import { useModelCleanup } from "./use-model-cleanup";
import { useModelSync } from "./use-model-sync";
import { useUpstreamModelPicker } from "./use-upstream-model-picker";
import { useModelsDevPrefill } from "./use-models-dev-prefill";

function expiresAtToInputValue(value: unknown): string {
  // 后端返回 UTC（带 Z 的 ISO 或裸 UTC 串），datetime-local 控件需要浏览器本地墙上时间。
  const date = value instanceof Date ? value : typeof value === "string" && value ? new Date(value.includes("T") ? value : value.replace(" ", "T")) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// datetime-local 输出的是浏览器本地墙上时间（无时区），转成带 Z 的 ISO 提交，由后端按绝对时刻存储为 UTC。
function expiresAtFromInputValue(value: string): string {
  if (!value.trim()) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

// 分时倍率换算失败时必须阻断提交，而不是把墙上时间当 UTC 静默落库。
// 用返回值而不是直接 catch 赋值，避免依赖 try/catch 的确定赋值推断。
type BuildResult<T> = { ok: true; value: T } | { ok: false; message: string };

function tryBuild<T>(build: () => T): BuildResult<T> {
  try {
    return { ok: true, value: build() };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message ? error.message : "分时倍率换算失败，请检查时段设置。",
    };
  }
}

// 表单里按「每行 Name: Value」编辑，落库是 JSON 字符串
function formatCustomHeadersInput(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    return Object.entries(parsed as Record<string, unknown>)
      .filter(([, value]) => typeof value === "string")
      .map(([name, value]) => `${name}: ${value as string}`)
      .join("\n");
  } catch {
    return "";
  }
}

// 解析失败返回 {} 会让用户以为保存成功却清空了配置，故返回 null 由调用方拦下；
// 保留原始对象的键序以便与后端一致地报出首个非法项
function parseCustomHeadersInput(value: string): Record<string, string> | null {
  const headers: Record<string, string> = {};
  for (const line of value.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const separatorAt = trimmed.indexOf(":");
    if (separatorAt <= 0) return null;
    headers[trimmed.slice(0, separatorAt).trim()] = trimmed.slice(separatorAt + 1).trim();
  }
  return headers;
}

// 表单里按「源: 目标」每行编辑，落库是 [{ from, to }] 数组
function formatHeaderMappingsInput(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return "";
    return parsed
      .filter((item): item is HeaderMapping => Boolean(item) && typeof item === "object" && typeof (item as HeaderMapping).from === "string" && typeof (item as HeaderMapping).to === "string")
      .map((item) => `${item.from}: ${item.to}`)
      .join("\n");
  } catch {
    return "";
  }
}

// 解析失败返回 null 由调用方拦下，避免用户以为保存成功却清空了配置；
// 只校验形态，名称合法性与黑名单交由后端 validateHeaderMappings 统一裁定
function parseHeaderMappingsInput(value: string): HeaderMapping[] | null {
  const mappings: HeaderMapping[] = [];
  for (const line of value.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const separatorAt = trimmed.indexOf(":");
    if (separatorAt <= 0) return null;
    mappings.push({ from: trimmed.slice(0, separatorAt).trim(), to: trimmed.slice(separatorAt + 1).trim() });
  }
  return mappings;
}

// 保留入参顺序的受限并发映射
async function runWithConcurrencyLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export function useChannelAdmin() {
  const { toast } = useToast();
  const { channels, error, loadChannels } = useChannelRecords();
  const [testingModelId, setTestingModelId] = useState<number | null>(null);

  const [channelDrawerOpen, setChannelDrawerOpen] = useState(false);
  const [channelEditingId, setChannelEditingId] = useState<number | null>(null);
  const [channelEditingCanViewApiKey, setChannelEditingCanViewApiKey] = useState(false);
  const [channelEditingCanManagePrivacy, setChannelEditingCanManagePrivacy] = useState(true);
  const [channelEditingHasStoredApiKey, setChannelEditingHasStoredApiKey] = useState(false);
  const [channelEditingStoredApiKeyMask, setChannelEditingStoredApiKeyMask] = useState("");
  const [revealingApiKey, setRevealingApiKey] = useState(false);
  const [channelForm, setChannelForm] = useState<ChannelForm>(initialChannelForm);
  const [defaultModelIsPublic, setDefaultModelIsPublic] = useState(true);
  const [channelModels, setChannelModels] = useState<ChannelModelDraft[]>([baseDraft(channelForm.supported_protocols)]);

  const [modelDrawerOpen, setModelDrawerOpen] = useState(false);
  const [modelEditingId, setModelEditingId] = useState<number | null>(null);
  const [modelForm, setModelForm] = useState<ModelForm>(initialModelForm);

  const upstreamPicker = useUpstreamModelPicker({
    channelModels,
    setChannelModels,
    getDefaultProtocols: () => channelForm.supported_protocols,
    defaultModelIsPublic,
  });

  const modelsDev = useModelsDevPrefill({
    channelModels,
    setChannelModels,
    defaultModelIsPublic,
  });

  const modelCleanup = useModelCleanup({ channels, loadChannels });
  const modelSync = useModelSync({ channels, loadChannels });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await authedFetch("/api/admin/settings");
      const payload = await response.json().catch(() => null);
      if (cancelled || !response.ok || !payload?.data || typeof payload.data !== "object") return;
      setDefaultModelIsPublic(payload.data.default_model_is_public !== 0);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function baseDraft(protocols: Protocol[]): ChannelModelDraft {
    return {
      ...initialModelDraft,
      is_public: defaultModelIsPublic,
      upstream_protocol: protocols[0] ?? "chat_completions",
      supported_protocols: [...protocols],
    };
  }

  function openCreateChannel() {
    setChannelEditingId(null);
    setChannelEditingCanViewApiKey(true);
    setChannelEditingCanManagePrivacy(true);
    setChannelEditingHasStoredApiKey(false);
    setChannelEditingStoredApiKeyMask("");
    setChannelForm({ ...initialChannelForm });
    setChannelModels([baseDraft(initialChannelForm.supported_protocols)]);
    setChannelDrawerOpen(true);
  }

  function openEditChannel(row: Channel) {
    const supportedProtocols = parseSupportedProtocols(row.supported_protocols);
    const canViewKey = row.can_view_api_key === true;
    // 每次打开都按当前浏览器时区把库里的 UTC 时段换算成墙上时间；时区变了只在本次编辑内有效
    const timeZone = browserTimeZone();
    const timeRestrictions = parseTimeWindows(row.time_restrictions ?? "", timeZone);
    // 与运行时判定、列表徽标共用同一份三态判断：broken 时该渠道此刻对所有请求不可用
    const timeRestrictionsBroken = describeTimeRestrictions(row.time_restrictions ?? "") === "broken";
    if (timeRestrictionsBroken) {
      toast({
        variant: "error",
        description: "该渠道的限制时段配置无法解析，当前对所有请求不可用；请重新填写时段，或点「取消限制」清空后再保存。",
        durationMs: 6000,
      });
    }
    if (timeRestrictions.failed.length > 0) {
      toast({
        variant: "error",
        description: `第 ${timeRestrictions.failed.map((index) => index + 1).join("、")} 个限制时段填写有误（时间不完整、格式非法或无法换算），请重新填写后再保存。`,
      });
    }
    setChannelEditingId(row.id);
    setChannelEditingCanViewApiKey(canViewKey);
    setChannelEditingCanManagePrivacy(row.can_manage_api_key_privacy === true);
    const storedMask = row.api_key ?? "";
    setChannelEditingHasStoredApiKey(canViewKey && storedMask !== "");
    setChannelEditingStoredApiKeyMask(canViewKey ? storedMask : "");
    setChannelForm({
      name: row.name,
      base_url: row.base_url,
      // 明文不回填输入框：回填脱敏值会被当成"未修改"以外的输入提交，进而覆盖真实密钥
      api_key: "",
      api_key_private: row.api_key_private === 1,
      user_agent: row.user_agent ?? "",
      proxy_url: row.proxy_url ?? "",
      supported_protocols: supportedProtocols,
      weight: row.weight,
      max_concurrency: row.max_concurrency,
      timeout: row.timeout,
      quota_mode: normalizeChannelQuotaMode(row.quota_mode),
      quota_tokens: row.quota_tokens != null ? String(row.quota_tokens) : "",
      quota_requests: row.quota_requests != null ? String(row.quota_requests) : "",
      period_cycles: cyclesToDrafts(parsePeriodCycles(row.period_cycles)),
      force_include_usage: row.force_include_usage === 1,
      auto_sync_models: row.auto_sync_models === 1,
      auto_sync_exclude: formatAutoSyncExcludeInput(row.auto_sync_exclude),
      ua_restrictions: row.ua_restrictions ?? "",
      expires_at: expiresAtToInputValue(row.expires_at),
      time_restrictions: timeRestrictions.windows,
      time_restrictions_time_zone: timeZone,
      time_restrictions_broken: timeRestrictionsBroken,
      custom_headers: formatCustomHeadersInput(row.custom_headers),
      request_body_omit: formatRequestBodyOmitInput(row.request_body_omit),
      header_mappings: formatHeaderMappingsInput(row.header_mappings),
      group_name: row.group_name ?? "",
      retry_status_codes: formatRetryStatusCodesInput(row.retry_status_codes),
      multiplier_schedules: schedulesToDrafts(parseMultiplierSchedules(row.multiplier_schedules)),
    });
    setChannelModels([baseDraft(supportedProtocols)]);
    setChannelDrawerOpen(true);
  }

  function updateChannelForm(patch: Partial<ChannelForm>) {
    setChannelForm((prev) => ({ ...prev, ...patch }));
  }

  // 明文只在用户显式点击时单次取回并填入输入框，不随列表下发
  async function revealChannelApiKey() {
    if (channelEditingId === null || revealingApiKey) return;
    setRevealingApiKey(true);
    try {
      const response = await authedFetch(`/api/admin/channels/${channelEditingId}/api-key`);
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        toast({ variant: "error", description: getApiMessage(data, "读取 API Key 失败。") });
        return;
      }
      const plain = typeof data?.data?.api_key === "string" ? data.data.api_key : "";
      if (plain === "") {
        toast({ variant: "info", description: "该渠道未保存 API Key。" });
        return;
      }
      setChannelForm((prev) => ({ ...prev, api_key: plain }));
    } finally {
      setRevealingApiKey(false);
    }
  }

  function updateSupportedProtocols(protocols: Protocol[]) {
    const nextProtocols: Protocol[] = protocols.length > 0 ? protocols : ["chat_completions"];
    setChannelForm((prev) => ({ ...prev, supported_protocols: nextProtocols }));
    setChannelModels((prev) => prev.map((item) => {
      const filtered = item.supported_protocols.filter((p) => nextProtocols.includes(p));
      const nextSupported = filtered.length > 0 ? filtered : [nextProtocols[0]];
      return {
        ...item,
        supported_protocols: nextSupported,
        upstream_protocol: nextSupported.includes(item.upstream_protocol) ? item.upstream_protocol : nextSupported[0],
      };
    }));
  }

  function addChannelModelDraft(protocols = channelForm.supported_protocols) {
    setChannelModels((prev) => [...prev, baseDraft(protocols)]);
  }

  function importChannelModelDrafts(names: string[], protocols: Protocol[]) {
    const trimmed = names.map((name) => name.trim()).filter(Boolean);
    if (trimmed.length === 0) {
      toast({ variant: "info", description: "没有可导入的模型名。" });
      return;
    }
    const existing = new Set(channelModels.map((draft) => draft.alias.trim().toLowerCase()).filter(Boolean));
    const seen = new Set<string>();
    const added: ChannelModelDraft[] = [];
    let skipped = 0;
    for (const name of trimmed) {
      const key = name.toLowerCase();
      if (seen.has(key) || existing.has(key)) {
        skipped += 1;
        continue;
      }
      seen.add(key);
      added.push({
        ...baseDraft(protocols),
        alias: name,
        real_model: name,
      });
    }
    if (added.length === 0) {
      toast({ variant: "info", description: `全部为重复别名，已跳过 ${skipped} 个，无新增。` });
      return;
    }
    setChannelModels((prev) => {
      const withoutBlanks = prev.filter((draft) => draft.alias.trim() !== "" || draft.real_model.trim() !== "");
      return [...withoutBlanks, ...added];
    });
    const parts = [`已添加 ${added.length} 个模型`];
    if (skipped > 0) parts.push(`${skipped} 个重复已跳过`);
    toast({ variant: "success", description: `${parts.join("，")}。` });
  }

  function removeChannelModelDraft(index: number) {
    setChannelModels((prev) => prev.filter((_, i) => i !== index));
  }

  function updateChannelModelDraft(index: number, patch: Partial<ChannelModelDraft>) {
    setChannelModels((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }

  function buildQuotaPayload(form: ChannelForm) {
    return {
      quota_mode: form.quota_mode,
      quota_tokens: form.quota_tokens.trim() ? Number(form.quota_tokens) : null,
      quota_requests: form.quota_requests.trim() ? Number(form.quota_requests) : null,
      period_cycles: draftsToPayload(form.period_cycles),
      // 精简版没有分时倍率判定，客户端不发该字段，避免把渠道上的既有配置顺手清空
      ...(modelGateFeatures.periodQuota ? { multiplier_schedules: scheduleDraftsToPayload(form.multiplier_schedules) } : {}),
    };
  }

  async function submitChannel(event: FormEvent) {
    event.preventDefault();

    const customHeaders = parseCustomHeadersInput(channelForm.custom_headers);
    if (customHeaders === null) {
      toast({ variant: "error", description: "自定义 Header 需按「名称: 值」每行一条填写。" });
      return;
    }
    const headerMappings = parseHeaderMappingsInput(channelForm.header_mappings);
    if (headerMappings === null) {
      toast({ variant: "error", description: "请求头映射需按「源: 目标」每行一条填写。" });
      return;
    }
    const requestBodyOmit = parseRequestBodyOmitInput(channelForm.request_body_omit);
    if (requestBodyOmit === null) {
      toast({
        variant: "error",
        description: `剔除字段每行一个顶层字段名（最多 ${REQUEST_BODY_OMIT_MAX_ENTRIES} 项，单个最长 ${REQUEST_BODY_OMIT_FIELD_NAME_MAX_LENGTH} 字符，仅允许字母、数字与下划线）。`,
      });
      return;
    }
    const autoSyncExclude = parseAutoSyncExcludeInput(channelForm.auto_sync_exclude);
    if (autoSyncExclude === null) {
      toast({
        variant: "error",
        description: `自动同步排除模型每行一个上游模型 ID（最多 ${AUTO_SYNC_EXCLUDE_MAX_ENTRIES} 条，单条最长 ${AUTO_SYNC_EXCLUDE_MAX_LENGTH} 字符，支持 * 通配）。`,
      });
      return;
    }

    // 未选星期的行表达不了任何限制，静默丢弃等于把这条限制删掉；
    // 要求显式选星期或删除该行，避免「以为还在限制、其实已经放开」
    const unassigned = channelForm.time_restrictions
      .map((win, index) => (win.days.length === 0 ? index + 1 : 0))
      .filter((position) => position > 0);
    if (unassigned.length > 0) {
      toast({
        variant: "error",
        description: `第 ${unassigned.join("、")} 个限制时段未选生效星期，请选择星期或删除该行后再保存。`,
      });
      return;
    }

    // 限制时段：表单里是墙上时间，提交前换算成 UTC。有行换算不可行（如落在夏令时空档）时
    // 整份表单都不提交，避免存进一份错位的时段
    const restrictions = serializeTimeWindows(channelForm.time_restrictions, channelForm.time_restrictions_time_zone);
    if (restrictions.failed.length > 0) {
      toast({
        variant: "error",
        description: `第 ${restrictions.failed.map((index) => index + 1).join("、")} 个限制时段无法换算（开始时间等于结束时间，或该时分落在所选时区的夏令时空档里），请调整后再保存。`,
      });
      return;
    }
    const timeRestrictionsJson = restrictions.json;
    // 损坏的限制时段回填后是 0 行，和「管理员主动清空」无法区分：
    // 这时不发送该字段（服务端保持原值、渠道继续不可用），避免一次无关修改就静默解除限制
    const preserveBrokenRestrictions = channelForm.time_restrictions_broken
      && channelForm.time_restrictions.length === 0;

    // 分时档要把浏览器墙上时间换算成 UTC，换算不可行（如落在夏令时空档）时中断提交，
    // 否则会把墙上时间当 UTC 存进库，整档时段静默偏移数小时
    const quota = tryBuild(() => buildQuotaPayload(channelForm));
    if (!quota.ok) {
      toast({ variant: "error", description: quota.message });
      return;
    }
    const quotaPayload = quota.value;

    if (channelEditingId === null) {
      const draftModels = channelModels
        .map((item) => ({
          alias: item.alias.trim(),
          real_model: item.real_model.trim(),
          upstream_protocol: item.upstream_protocol,
          supported_protocols: item.supported_protocols,
          copilot_compatibility: item.copilot_compatibility,
          is_public: item.is_public,
          enabled: item.enabled,
          weight: item.weight,
          token_multiplier: item.token_multiplier,
          request_multiplier: item.request_multiplier,
          max_concurrency: item.max_concurrency,
          quota_mode: item.quota_mode,
        }))
        .filter((item) => item.alias && item.real_model);

      const response = await authedFetch("/api/admin/channels", {
        method: "POST",
        body: JSON.stringify({
          name: channelForm.name,
          base_url: channelForm.base_url,
          api_key: channelForm.api_key,
          api_key_private: channelForm.api_key_private,
          user_agent: channelForm.user_agent,
          proxy_url: channelForm.proxy_url,
          supported_protocols: channelForm.supported_protocols,
          weight: channelForm.weight,
          max_concurrency: channelForm.max_concurrency,
          timeout: channelForm.timeout,
          force_include_usage: channelForm.force_include_usage,
          auto_sync_models: channelForm.auto_sync_models,
          auto_sync_exclude: autoSyncExclude,
          ua_restrictions: channelForm.ua_restrictions,
          expires_at: expiresAtFromInputValue(channelForm.expires_at),
          time_restrictions: timeRestrictionsJson,
          custom_headers: customHeaders,
          request_body_omit: requestBodyOmit,
          header_mappings: headerMappings,
          group_name: channelForm.group_name.trim(),
          retry_status_codes: normalizeRetryStatusCodes(channelForm.retry_status_codes),
          ...quotaPayload,
          models: draftModels,
        }),
      });
      const data = await response.json().catch(() => null);

      if (response.ok) {
        toast({ variant: "success", description: getApiMessage(data, "创建渠道成功。") });
        setChannelDrawerOpen(false);
        await loadChannels();
        return;
      }
      toast({ variant: "error", description: getApiMessage(data, "创建渠道失败。") });
      return;
    }

    const updateBody: Record<string, unknown> = {
      name: channelForm.name,
      base_url: channelForm.base_url,
      user_agent: channelForm.user_agent,
      proxy_url: channelForm.proxy_url,
      supported_protocols: channelForm.supported_protocols,
      weight: channelForm.weight,
      max_concurrency: channelForm.max_concurrency,
      timeout: channelForm.timeout,
      force_include_usage: channelForm.force_include_usage,
      auto_sync_models: channelForm.auto_sync_models,
      auto_sync_exclude: autoSyncExclude,
      ua_restrictions: channelForm.ua_restrictions,
      expires_at: expiresAtFromInputValue(channelForm.expires_at),
      time_restrictions: timeRestrictionsJson,
      custom_headers: customHeaders,
      request_body_omit: requestBodyOmit,
      header_mappings: headerMappings,
      group_name: channelForm.group_name.trim(),
      retry_status_codes: normalizeRetryStatusCodes(channelForm.retry_status_codes),
      ...quotaPayload,
    };
    // 字段缺席 = 服务端保持原值：损坏且未回填的时段原样保留，渠道继续按不可用处理
    if (preserveBrokenRestrictions) {
      delete updateBody.time_restrictions;
      toast({
        variant: "info",
        description: "本次未修改限制时段，该渠道仍对所有请求不可用；如需取消限制，请点「取消限制」后再保存。",
        durationMs: 6000,
      });
    }
    // 输入框留空表示不修改已保存的密钥：省略 api_key 字段，避免空串被当作清空
    if (channelEditingCanViewApiKey && channelForm.api_key !== "") updateBody.api_key = channelForm.api_key;
    if (channelEditingCanManagePrivacy) updateBody.api_key_private = channelForm.api_key_private;

    const response = await authedFetch(`/api/admin/channels/${channelEditingId}`, {
      method: "PUT",
      body: JSON.stringify(updateBody),
    });
    const data = await response.json().catch(() => null);

    if (response.ok) {
      toast({ variant: "success", description: getApiMessage(data, "更新渠道成功。") });
      setChannelDrawerOpen(false);
      // 抽屉关闭后状态不能停留在提交前的值：否则再次打开同一渠道时，
      // 「显示明文/清空」按钮会依据过期的"是否已存密钥"错误展示
      setChannelEditingHasStoredApiKey(false);
      setChannelEditingStoredApiKeyMask("");
      await loadChannels();
      return;
    }
    toast({ variant: "error", description: getApiMessage(data, "更新渠道失败。") });
  }

  // 显式清空密钥：单独提交空串，与「留空表示不修改」区分开
  async function clearChannelApiKey() {
    if (channelEditingId === null) return;
    const response = await authedFetch(`/api/admin/channels/${channelEditingId}`, {
      method: "PUT",
      body: JSON.stringify({ api_key: "" }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      toast({ variant: "error", description: getApiMessage(data, "清空 API Key 失败。") });
      return;
    }
    toast({ variant: "success", description: "API Key 已清空。" });
    setChannelEditingHasStoredApiKey(false);
    setChannelEditingStoredApiKeyMask("");
    // 清空只提交了 api_key 一个字段，抽屉内其它未保存的编辑并未落库；
    // 关闭抽屉避免用户在"已保存"的错觉下继续操作
    setChannelDrawerOpen(false);
    await loadChannels();
  }

  async function toggleChannel(row: Channel) {
    const response = await authedFetch(`/api/admin/channels/${row.id}`, {
      method: "PUT",
      body: JSON.stringify({ enabled: row.enabled !== 1 }),
    });
    const data = await response.json().catch(() => null);
    if (response.ok) {
      toast({ variant: "success", description: getApiMessage(data, "更新渠道状态成功。") });
      await loadChannels();
      return;
    }
    toast({ variant: "error", description: getApiMessage(data, "更新渠道状态失败。") });
  }

  async function removeChannel(id: number) {
    const response = await authedFetch(`/api/admin/channels/${id}`, { method: "DELETE" });
    const data = await response.json().catch(() => null);
    if (response.ok) {
      toast({ variant: "success", description: getApiMessage(data, "删除渠道成功。") });
      await loadChannels();
      return;
    }
    toast({ variant: "error", description: getApiMessage(data, "删除渠道失败。") });
  }

  async function testModel(row: ModelRow) {
    setTestingModelId(row.id);
    try {
      const response = await authedFetch(`/api/admin/models/${row.id}/test`, {
        method: "POST",
      });
      const data = await response.json().catch(() => null);
      const payload = data?.data as
        | {
            status: number | null;
            latency_ms: number;
            summary?: string | null;
            body_preview: string;
          }
        | undefined;

      const suffix = payload
        ? `HTTP ${payload.status ?? "-"}，${payload.latency_ms}ms${
            payload.summary
              ? `，${payload.summary}`
              : payload.body_preview
                ? `，${payload.body_preview}`
                : ""
          }`
        : "";

      if (response.ok) {
        toast({
          variant: "success",
          description: suffix ? `模型测试成功。${suffix}` : getApiMessage(data, "模型测试成功。"),
        });
        return;
      }

      toast({
        variant: "error",
        description: suffix ? `模型测试失败。${suffix}` : getApiMessage(data, "模型测试失败。"),
      });
    } finally {
      setTestingModelId(null);
    }
  }

  function openCreateModel(channelId: number) {
    const channel = channels.find((item) => item.id === channelId);
    const supportedProtocols = parseSupportedProtocols(channel?.supported_protocols);
    setModelEditingId(null);
    setModelForm({
      ...initialModelForm,
      channel_id: channelId,
      upstream_protocol: supportedProtocols[0] ?? "chat_completions",
      supported_protocols: [...supportedProtocols],
    });
    setChannelModels([baseDraft(supportedProtocols)]);
    setModelDrawerOpen(true);
  }

  function openEditModel(row: ModelRow) {
    const modelProtocols = parseSupportedProtocols(row.supported_protocols);
    setModelEditingId(row.id);
    setModelForm({
      alias: row.alias,
      real_model: row.real_model,
      channel_id: row.channel_id,
      upstream_protocol: row.upstream_protocol,
      supported_protocols: modelProtocols,
      copilot_compatibility: row.copilot_compatibility === 1,
      supports_vision: row.supports_vision === 1,
      is_public: row.is_public === 1,
      weight: row.weight,
      token_multiplier: row.token_multiplier ?? 1,
      request_multiplier: row.request_multiplier ?? 1,
      max_concurrency: row.max_concurrency ?? 0,
      quota_mode: row.quota_mode ?? "follow_group",
      quota_tokens: row.quota_tokens != null ? String(row.quota_tokens) : "",
      quota_requests: row.quota_requests != null ? String(row.quota_requests) : "",
      period_cycles: cyclesToDrafts(parsePeriodCycles(row.period_cycles)),
      multiplier_schedules: schedulesToDrafts(parseMultiplierSchedules(row.multiplier_schedules)),
      enabled: row.enabled === 1,
      ua_restrictions: row.ua_restrictions ?? "",
      expires_at: expiresAtToInputValue(row.expires_at),
      system_prompt: row.system_prompt ?? "",
      retry_status_codes: formatRetryStatusCodesInput(row.retry_status_codes),
    });
    setModelDrawerOpen(true);
  }

  function updateModelForm(patch: Partial<ModelForm>) {
    setModelForm((prev) => ({ ...prev, ...patch }));
  }

  function updateModelChannel(channelId: number) {
    const channel = channels.find((item) => item.id === channelId);
    const protocols = parseSupportedProtocols(channel?.supported_protocols);
    setModelForm((prev) => {
      const filtered = prev.supported_protocols.filter((p) => protocols.includes(p));
      const nextSupported = filtered.length > 0 ? filtered : [protocols[0]];
      return {
        ...prev,
        channel_id: channelId,
        supported_protocols: nextSupported,
        upstream_protocol: nextSupported.includes(prev.upstream_protocol) ? prev.upstream_protocol : nextSupported[0],
      };
    });
    if (modelEditingId === null) {
      setChannelModels([baseDraft(protocols)]);
    }
  }

  function buildModelQuotaPayload(form: ModelForm) {
    return {
      quota_mode: form.quota_mode,
      quota_tokens: form.quota_tokens.trim() ? Number(form.quota_tokens) : null,
      quota_requests: form.quota_requests.trim() ? Number(form.quota_requests) : null,
      period_cycles: draftsToPayload(form.period_cycles),
    };
  }

  async function submitModel(event: FormEvent) {
    event.preventDefault();

    if (modelEditingId === null) {
      const draftModels = channelModels
        .map((item) => ({
          alias: item.alias.trim(),
          real_model: item.real_model.trim(),
          channel_id: modelForm.channel_id,
          upstream_protocol: item.upstream_protocol,
          supported_protocols: item.supported_protocols,
          copilot_compatibility: item.copilot_compatibility,
          supports_vision: item.supports_vision,
          is_public: item.is_public,
          weight: item.weight,
          token_multiplier: item.token_multiplier,
          request_multiplier: item.request_multiplier,
          max_concurrency: item.max_concurrency,
          quota_mode: item.quota_mode,
          enabled: item.enabled,
        }))
        .filter((item) => item.alias && item.real_model);

      if (draftModels.length === 0) {
        toast({ variant: "error", description: "请至少填写一个模型草稿。" });
        return;
      }

      const batchSize = 5;
      const results: PromiseSettledResult<{ ok: boolean; draft: typeof draftModels[number]; data: unknown }>[] = [];
      for (let i = 0; i < draftModels.length; i += batchSize) {
        const batch = draftModels.slice(i, i + batchSize);
        const batchResults = await Promise.allSettled(
          batch.map((draft) =>
            authedFetch("/api/admin/models", {
              method: "POST",
              body: JSON.stringify(draft),
            }).then(async (response) => {
              const data = await response.json().catch(() => null);
              return { ok: response.ok, draft, data };
            }),
          ),
        );
        results.push(...batchResults);
      }

      let successCount = 0;
      const failures: string[] = [];
      const failedDrafts: ChannelModelDraft[] = [];
      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        if (result.status === "fulfilled") {
          const { ok, draft, data } = result.value;
          if (ok) {
            successCount += 1;
          } else {
            failures.push(`${draft.real_model}（${getApiMessage(data, "创建失败")}）`);
            failedDrafts.push({
              alias: draft.alias,
              real_model: draft.real_model,
              upstream_protocol: draft.upstream_protocol,
              supported_protocols: draft.supported_protocols,
              copilot_compatibility: draft.copilot_compatibility,
              supports_vision: draft.supports_vision,
              is_public: draft.is_public,
              weight: draft.weight,
              token_multiplier: draft.token_multiplier,
              request_multiplier: draft.request_multiplier,
              max_concurrency: draft.max_concurrency,
              quota_mode: draft.quota_mode ?? "follow_group",
              enabled: draft.enabled,
            });
          }
        } else {
          const draft = draftModels[i];
          failures.push(`${draft.real_model}（请求异常）`);
          failedDrafts.push({
            alias: draft.alias,
            real_model: draft.real_model,
            upstream_protocol: draft.upstream_protocol,
            supported_protocols: draft.supported_protocols,
            copilot_compatibility: draft.copilot_compatibility,
            supports_vision: draft.supports_vision,
            is_public: draft.is_public,
            weight: draft.weight,
            token_multiplier: draft.token_multiplier,
            request_multiplier: draft.request_multiplier,
            max_concurrency: draft.max_concurrency,
            quota_mode: draft.quota_mode ?? "follow_group",
            enabled: draft.enabled,
          });
        }
      }

      if (failures.length === 0) {
        toast({ variant: "success", description: `已创建 ${successCount} 个模型。` });
        setModelDrawerOpen(false);
        await loadChannels();
        return;
      }
      toast({
        variant: successCount > 0 ? "info" : "error",
        description: `已创建 ${successCount} 个模型，${failures.length} 个失败：${failures.slice(0, 3).join("；")}${failures.length > 3 ? " 等" : ""}。`,
        durationMs: 6000,
      });
      setChannelModels(failedDrafts.length > 0 ? failedDrafts : [baseDraft(selectedChannelProtocols)]);
      if (successCount > 0) await loadChannels();
      return;
    }

    // 草稿里的分时档是浏览器墙上时间，必须先换算成 UTC 再提交；精简版没有该功能，
    // 字段留 undefined（JSON.stringify 会整个丢掉），服务端按「字段缺席保持原值」处理
    const schedules = modelGateFeatures.periodQuota
      ? tryBuild(() => scheduleDraftsToPayload(modelForm.multiplier_schedules))
      : null;
    if (schedules && !schedules.ok) {
      toast({ variant: "error", description: schedules.message });
      return;
    }

    const body: Record<string, unknown> = {
      ...modelForm,
      expires_at: expiresAtFromInputValue(modelForm.expires_at),
      ua_restrictions: modelForm.ua_restrictions,
      retry_status_codes: normalizeRetryStatusCodes(modelForm.retry_status_codes),
      ...buildModelQuotaPayload(modelForm),
      multiplier_schedules: schedules?.ok ? schedules.value : undefined,
    };

    const response = await authedFetch(`/api/admin/models/${modelEditingId}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (response.ok) {
      toast({ variant: "success", description: getApiMessage(data, "更新模型成功。") });
      setModelDrawerOpen(false);
      await loadChannels();
      return;
    }
    toast({ variant: "error", description: getApiMessage(data, "更新模型失败。") });
  }

  async function toggleModel(row: ModelRow) {
    const response = await authedFetch(`/api/admin/models/${row.id}`, {
      method: "PUT",
      body: JSON.stringify({ enabled: row.enabled !== 1 }),
    });
    const data = await response.json().catch(() => null);
    if (response.ok) {
      toast({ variant: "success", description: getApiMessage(data, "更新模型状态成功。") });
      await loadChannels();
      return;
    }
    toast({ variant: "error", description: getApiMessage(data, "更新模型状态失败。") });
  }

  async function removeModel(id: number) {
    const response = await authedFetch(`/api/admin/models/${id}`, { method: "DELETE" });
    const data = await response.json().catch(() => null);
    if (response.ok) {
      toast({ variant: "success", description: getApiMessage(data, "删除模型成功。") });
      await loadChannels();
      return;
    }
    toast({ variant: "error", description: getApiMessage(data, "删除模型失败。") });
  }

  // 批量操作逐条调用既有单条接口：模型更新/删除都带渠道启用级联与配额副作用，
  // 走同一入口可避免在此重复实现一套规则；并发受限以免打满连接池
  async function bulkSetModelEnabled(ids: number[], enabled: boolean) {
    if (ids.length === 0) return;
    const results = await runWithConcurrencyLimit(ids, 5, async (id) => {
      const response = await authedFetch(`/api/admin/models/${id}`, {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      });
      return response.ok;
    });
    const okCount = results.filter(Boolean).length;
    const failed = results.length - okCount;
    if (okCount > 0) await loadChannels();
    toast({
      variant: failed > 0 ? "error" : "success",
      description:
        failed > 0
          ? `已${enabled ? "启用" : "禁用"} ${okCount} 个模型，${failed} 个失败。`
          : `已${enabled ? "启用" : "禁用"} ${okCount} 个模型。`,
    });
  }

  async function bulkRemoveModels(ids: number[]) {
    if (ids.length === 0) return;
    const results = await runWithConcurrencyLimit(ids, 5, async (id) => {
      const response = await authedFetch(`/api/admin/models/${id}`, { method: "DELETE" });
      return response.ok;
    });
    const okCount = results.filter(Boolean).length;
    const failed = results.length - okCount;
    if (okCount > 0) await loadChannels();
    toast({
      variant: failed > 0 ? "error" : "success",
      description: failed > 0 ? `已删除 ${okCount} 个模型，${failed} 个失败。` : `已删除 ${okCount} 个模型。`,
    });
  }

  const allModels: ModelWithChannel[] = channels.flatMap((channel) =>
    (channel.models ?? []).map((model) => ({
      ...model,
      channel_name: channel.name,
      channel_weight: channel.weight,
      channel_enabled: channel.enabled,
      channel_multiplier_schedules: channel.multiplier_schedule_list ?? parseMultiplierSchedules(channel.multiplier_schedules),
    })),
  );
  const selectedChannel = channels.find((item) => item.id === modelForm.channel_id);
  const selectedChannelProtocols = parseSupportedProtocols(selectedChannel?.supported_protocols);
  const activeDraftProtocols = modelDrawerOpen && modelEditingId === null ? selectedChannelProtocols : channelForm.supported_protocols;

  const periodQuotaEnabled = modelGateFeatures.periodQuota;

  return {
    activeDraftProtocols,
    addChannelModelDraft,
    allModels,
    bulkRemoveModels,
    bulkSetModelEnabled,
    importChannelModelDrafts,
    channelDrawerOpen,
    channelEditingId,
    channelEditingCanViewApiKey,
    channelEditingCanManagePrivacy,
    channelEditingHasStoredApiKey,
    channelEditingStoredApiKeyMask,
    channelForm,
    channelModels,
    channels,
    cleanupPreview: modelCleanup.cleanupPreview,
    closeCleanupDialog: modelCleanup.closeCleanupDialog,
    closeSyncDialog: modelSync.closeSyncDialog,
    confirmCleanup: modelCleanup.confirmCleanup,
    confirmSync: modelSync.confirmSync,
    confirmUpstreamModelSelection: upstreamPicker.confirmUpstreamModelSelection,
    deletingCleanup: modelCleanup.deletingCleanup,
    error,
    modelDrawerOpen,
    modelEditingId,
    modelForm,
    modelsDevApplyPrefill: modelsDev.applyPrefill,
    modelsDevLoading: modelsDev.loading,
    modelsDevOpenPicker: modelsDev.openPicker,
    modelsDevPickerOpen: modelsDev.pickerOpen,
    modelsDevProviders: modelsDev.providers,
    modelsDevSetPickerOpen: modelsDev.setPickerOpen,
    openCreateChannel,
    clearChannelApiKey,
    openCreateModel,
    openEditChannel,
    openEditModel,
    periodQuotaEnabled,
    probingChannelIds: modelCleanup.probingChannelIds,
    previewingChannelIds: modelSync.previewingChannelIds,
    probingModels: upstreamPicker.probingModels,
    probeUpstreamModels: upstreamPicker.probeUpstreamModels,
    removeChannel,
    removeChannelModelDraft,
    removeModel,
    revealChannelApiKey,
    revealingApiKey,
    selectedChannel,
    selectedChannelProtocols,
    selectedStaleIds: modelCleanup.selectedStaleIds,
    selectedSyncIds: modelSync.selectedSyncIds,
    selectFilteredUpstreamModels: upstreamPicker.selectFilteredUpstreamModels,
    selectStaleModels: modelCleanup.selectStaleModels,
    selectSyncModels: modelSync.selectSyncModels,
    setChannelDrawerOpen,
    setModelDrawerOpen,
    setUpstreamPickerOpen: upstreamPicker.setUpstreamPickerOpen,
    setUpstreamPickerQuery: upstreamPicker.setUpstreamPickerQuery,
    startCleanup: modelCleanup.startCleanup,
    startSync: modelSync.startSync,
    submitChannel,
    submitModel,
    syncPreview: modelSync.syncPreview,
    syncing: modelSync.syncing,
    testingModelId,
    testModel,
    toggleChannel,
    toggleModel,
    toggleStaleModel: modelCleanup.toggleStaleModel,
    toggleSyncModel: modelSync.toggleSyncModel,
    toggleUpstreamModel: upstreamPicker.toggleUpstreamModel,
    updateChannelForm,
    updateChannelModelDraft,
    updateModelChannel,
    updateModelForm,
    updateSupportedProtocols,
    upstreamModelOptions: upstreamPicker.upstreamModelOptions,
    upstreamPickerOpen: upstreamPicker.upstreamPickerOpen,
    upstreamPickerQuery: upstreamPicker.upstreamPickerQuery,
  };
}
