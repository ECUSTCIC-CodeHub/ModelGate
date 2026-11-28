"use client";

import { useMemo } from "react";
import { ConfirmDialog } from "@/components/dashboard/confirm-dialog";
import { EmptyState } from "@/components/dashboard/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useResizableColumns, type ColumnWidthDef } from "@/lib/shared/use-resizable-columns";
import { Eraser, Loader2, Pencil, Plus, Power, RefreshCw, Trash2 } from "lucide-react";
import { describeTimeRestrictions } from "@/lib/gateway/channel-time";
import { parseSupportedProtocols, shortProtocolLabel, type Channel } from "./channel-model";

function isExpired(exp?: string | Date | null): boolean {
  if (!exp) return false;
  const t = (exp instanceof Date ? exp : new Date(exp.replace(" ", "T"))).getTime();
  return !Number.isNaN(t) && t <= Date.now();
}

// 三态与运行时、回填共用同一份判断：none 不限制 / ok 限时段 / broken 渠道不可用
function renderTimeRestrictionBadge(tr?: string | null) {
  let state: "none" | "ok" | "broken";
  try {
    state = describeTimeRestrictions(tr);
  } catch {
    // 拿不到判定时按异常展示，与运行时「无法确认就拒绝」的口径一致
    state = "broken";
  }
  if (state === "broken") {
    return <Badge variant="destructive" title="限制时段配置无法解析，该渠道当前对所有请求不可用；请编辑后重新保存">时段异常</Badge>;
  }
  if (state === "ok") return <Badge variant="outline">限时段</Badge>;
  return null;
}

export function ChannelTable({
  channels,
  onCreate,
  onEdit,
  onToggle,
  onCreateModel,
  probingChannelIds,
  previewingChannelIds,
  onPruneModels,
  onSyncModels,
  onRemove,
}: {
  channels: Channel[];
  onCreate: () => void;
  onEdit: (row: Channel) => void;
  onToggle: (row: Channel) => void;
  onCreateModel: (channelId: number) => void;
  probingChannelIds: Set<number>;
  previewingChannelIds: Set<number>;
  onPruneModels: (channelId: number) => void;
  onSyncModels: (channelId: number) => void;
  onRemove: (id: number) => void;
}) {
  const colDefs = useMemo<ColumnWidthDef[]>(
    () => [
      { key: "index", defaultWidth: 60, minWidth: 40 },
      { key: "name", defaultWidth: 140, minWidth: 80 },
      { key: "group", defaultWidth: 100, minWidth: 60 },
      { key: "baseUrl", defaultWidth: 140, minWidth: 80 },
      { key: "proxy", defaultWidth: 80, minWidth: 60 },
      { key: "status", defaultWidth: 90, minWidth: 72 },
      { key: "protocol", defaultWidth: 160, minWidth: 100 },
      { key: "weight", defaultWidth: 80, minWidth: 60 },
      { key: "concurrency", defaultWidth: 80, minWidth: 60 },
      { key: "timeout", defaultWidth: 80, minWidth: 60 },
      { key: "modelCount", defaultWidth: 80, minWidth: 60 },
      { key: "createdBy", defaultWidth: 100, minWidth: 60 },
    ],
    [],
  );

  const { widths, getResizeHandler } = useResizableColumns(colDefs, "channels");
  const totalMinWidth = colDefs.reduce((sum, c) => sum + c.minWidth, 0) + 460;

  if (channels.length === 0) {
    return (
      <EmptyState
        title="暂无接口渠道"
        description="先接入一个上游 API 渠道，再继续配置模型映射。"
        action={<Button onClick={onCreate}>新增渠道</Button>}
      />
    );
  }

  const th = (key: string, label: string, extraClass = "") => (
    <TableHead key={key} className={`relative ${extraClass}`} style={{ width: widths[key] }}>
      {label}
      <ResizeHandle onMouseDown={getResizeHandler(key)} />
    </TableHead>
  );

  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--color-border)]">
      <Table className="table-fixed" style={{ minWidth: totalMinWidth }}>
        <TableHeader>
          <TableRow>
            {th("index", "序号")}
            {th("name", "名称")}
            {th("group", "分组")}
            {th("baseUrl", "Base URL")}
            {th("proxy", "代理")}
            {th("status", "状态")}
            {th("protocol", "协议")}
            {th("weight", "权重")}
            {th("concurrency", "最大并发")}
            {th("timeout", "超时")}
            {th("modelCount", "模型数")}
            {th("createdBy", "添加人")}
            <TableHead className="sticky right-0 z-20 w-64 bg-[var(--color-surface-solid)] text-right shadow-[-8px_0_12px_-8px_rgba(0,0,0,0.18)]">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {channels.map((row, channelIndex) => (
            <TableRow key={row.id} className="group">
              <TableCell>{channelIndex + 1}</TableCell>
              <TableCell>{row.name}</TableCell>
              <TableCell>
                {row.group_name?.trim() ? <Badge variant="outline">{row.group_name}</Badge> : <span className="text-[var(--color-foreground-muted)]">-</span>}
              </TableCell>
              <TableCell className="max-w-72 truncate">{row.base_url}</TableCell>
              <TableCell>
                <Badge variant={row.proxy_url?.trim() ? "outline" : "secondary"}>
                  {row.proxy_url?.trim() ? "已配置" : "直连"}
                </Badge>
              </TableCell>
              <TableCell>
                <div className="flex flex-col items-start gap-1">
                  <Badge variant={row.enabled ? "default" : "secondary"}>{row.enabled ? "启用" : "禁用"}</Badge>
                  {isExpired(row.expires_at) && (
                    <Badge variant="destructive" title="过期渠道在路由中已不可用，将在管理员下次操作任意渠道后自动禁用">已过期</Badge>
                  )}
                  {renderTimeRestrictionBadge(row.time_restrictions)}
                </div>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {parseSupportedProtocols(row.supported_protocols).map((protocol) => (
                    <Badge key={protocol} variant="outline">{shortProtocolLabel(protocol)}</Badge>
                  ))}
                </div>
              </TableCell>
              <TableCell>{row.weight}</TableCell>
              <TableCell>{row.max_concurrency}</TableCell>
              <TableCell>{row.timeout}s</TableCell>
              <TableCell>{row.models?.length ?? 0}</TableCell>
              <TableCell>{row.created_by_username ?? "-"}</TableCell>
              <TableCell className="sticky right-0 z-10 bg-[var(--color-surface-solid)] p-0 shadow-[-8px_0_12px_-8px_rgba(0,0,0,0.18)] group-hover:bg-[var(--color-surface-solid-hover)]">
                <div className="flex items-center justify-end gap-1 whitespace-nowrap px-4 py-4">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => onEdit(row)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>编辑</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => onToggle(row)}>
                        <Power className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{row.enabled ? "禁用" : "启用"}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => onCreateModel(row.id)}>
                        <Plus className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>新增模型</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        disabled={previewingChannelIds.has(row.id)}
                        onClick={() => onSyncModels(row.id)}
                        aria-label={`同步渠道 ${row.name} 的上游模型`}
                      >
                        {previewingChannelIds.has(row.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>同步上游新增模型</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        disabled={!row.models?.length || probingChannelIds.has(row.id)}
                        onClick={() => onPruneModels(row.id)}
                        aria-label={`清理渠道 ${row.name} 上游已下架的模型`}
                      >
                        {probingChannelIds.has(row.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eraser className="h-4 w-4" />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{!row.models?.length ? "该渠道暂无模型" : "清理上游已下架的模型"}</TooltipContent>
                  </Tooltip>
                  <ConfirmDialog
                    trigger={
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0 text-[var(--color-destructive)] hover:text-[var(--color-destructive)]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    }
                    title={`删除渠道 ${row.name}？`}
                    description="删除渠道后，其下模型映射也将失效，此操作不可撤销。"
                    onConfirm={() => onRemove(row.id)}
                  />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
