import {
  Boxes,
  FlaskConical,
  Gauge,
  KeyRound,
  LayoutGrid,
  Settings2,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Ticket,
  UserCog,
  Users,
  Waypoints,
} from "lucide-react";
import type { DashboardMenuItem, Role } from "@/components/layout/dashboard-shell/types";
import { modelGateFeatures } from "@/lib/core/features";

const redeemEntries: DashboardMenuItem[] = [
  { href: "/dashboard/redeem", label: "兑换码", icon: Ticket },
  { href: "/dashboard/redeem-codes", label: "兑换码管理", icon: Ticket },
];

// 兑换码入口以运行时开关为准（构建版本不含该功能时恒为关闭）。
// 只暴露「是否展示」的判定，具体的运行时值由服务端注入，避免每个调用点各读一份配置。
function redeemEnabled(runtimeFeatures?: Record<string, boolean>): boolean {
  return modelGateFeatures.redeemCode && runtimeFeatures?.redeemCode !== false;
}

const playgroundEntry: DashboardMenuItem = { href: "/dashboard/playground", label: "操练场", icon: FlaskConical };

const adminMenus: DashboardMenuItem[] = [
  { href: "/dashboard", label: "首页概览", icon: LayoutGrid },
  { href: "/dashboard/logs", label: "请求日志", icon: Sparkles },
  { href: "/dashboard/keys", label: "密钥管理", icon: KeyRound },
  { href: "/dashboard/quota", label: "配额与限制", icon: Gauge },
  { href: "/dashboard/models", label: "模型列表", icon: Boxes },
  { href: "/dashboard/access", label: "接入指南", icon: Shield },
  { href: "/dashboard/channels", label: "渠道管理", icon: Waypoints },
  { href: "/dashboard/users", label: "用户管理", icon: UserCog },
  { href: "/dashboard/groups", label: "用户组管理", icon: Users },
  { href: "/dashboard/personal-settings", label: "个人设置", icon: SlidersHorizontal },
  { href: "/dashboard/settings", label: "系统设置", icon: Settings2 },
];

const userMenus: DashboardMenuItem[] = [
  { href: "/dashboard", label: "首页概览", icon: LayoutGrid },
  { href: "/dashboard/logs", label: "请求日志", icon: Sparkles },
  { href: "/dashboard/keys", label: "密钥管理", icon: KeyRound },
  { href: "/dashboard/quota", label: "配额与限制", icon: Gauge },
  { href: "/dashboard/models", label: "模型列表", icon: Boxes },
  { href: "/dashboard/access", label: "接入指南", icon: Shield },
  { href: "/dashboard/personal-settings", label: "个人设置", icon: SlidersHorizontal },
];

// 操练场放进「请求日志」之后：它是拿去验证路由与参数的，位置紧挨着看结果的地方。
function withPlayground(menus: DashboardMenuItem[], runtimeFeatures?: Record<string, boolean>): DashboardMenuItem[] {
  // 运行时开关只能收窄，将来把 playground 纳入可运行时关闭时这里不必再改判定方式
  if (!modelGateFeatures.playground || runtimeFeatures?.playground === false) return menus;
  const index = menus.findIndex((menu) => menu.href === "/dashboard/logs");
  if (index < 0) return [...menus, playgroundEntry];
  return [...menus.slice(0, index + 1), playgroundEntry, ...menus.slice(index + 1)];
}

// 管理员侧插入兑换码管理入口（关闭运行时开关后隐藏）。
export function getDashboardMenus(role: Role, runtimeFeatures?: Record<string, boolean>): DashboardMenuItem[] {
  const base = role === "admin" ? adminMenus : userMenus;
  const menus = withPlayground(base, runtimeFeatures);
  if (role !== "admin") return menus;
  if (!redeemEnabled(runtimeFeatures)) return menus;
  const usersIndex = menus.findIndex((menu) => menu.href === "/dashboard/users");
  const insertAt = usersIndex < 0 ? menus.length : usersIndex + 1;
  return [...menus.slice(0, insertAt), ...redeemEntries, ...menus.slice(insertAt)];
}

// 普通用户的兑换入口按需出现：只有已经持有定向额度（兑换过或管理员发放）时才展示，
// 避免未参与活动的用户被一个用不上的入口打扰；管理员可在「兑换码管理」页自行进入。
export function withRedeemEntry(menus: DashboardMenuItem[], showRedeemEntry: boolean, runtimeFeatures?: Record<string, boolean>): DashboardMenuItem[] {
  if (!redeemEnabled(runtimeFeatures) || !showRedeemEntry || menus.some((menu) => menu.href === "/dashboard/redeem")) return menus;
  const accessIndex = menus.findIndex((menu) => menu.href === "/dashboard/access");
  const entry = redeemEntries[0];
  if (accessIndex < 0) return [...menus, entry];
  return [...menus.slice(0, accessIndex), entry, ...menus.slice(accessIndex)];
}
