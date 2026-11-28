import { gatewayDb } from "@/lib/core/db";
import type { TransactionContext } from "@/lib/core/db/adapter";
import { parseAllowedModelAliases, stringifyAllowedModelAliases } from "@/lib/gateway/model-access";
import { createSerialQueue } from "@/lib/shared/async-queue";

type Queryable = Pick<TransactionContext, "query" | "execute">;

// 只有「未删除且非公开」的别名需要进白名单：公开模型不受白名单限制，
// 写进去只会让组白名单堆积一堆对权限无影响的条目。
// 不要求 enabled：渠道禁用时同步出的新模型是禁用态，等渠道重新启用时自动获得授权，
// 不必再人工补一次；禁用态的别名在路由上本就不可用，授权不产生额外放量。
async function selectWhitelistableAliases(db: Queryable, aliases: string[]): Promise<string[]> {
  const unique = [...new Set(aliases.map((alias) => alias.trim()).filter(Boolean))];
  if (unique.length === 0) return [];
  const placeholders = unique.map(() => "?").join(",");
  const rows = await db.query<{ alias: string }>(
    `SELECT DISTINCT alias FROM models
     WHERE alias IN (${placeholders}) AND deleted_at IS NULL AND is_public = 0`,
    unique,
  );
  const existing = new Set(rows.map((row) => row.alias));
  return unique.filter((alias) => existing.has(alias));
}

export type AutoWhitelistResult = {
  // 实际写入至少一个用户组的别名
  aliases: string[];
  // 被更新的用户组数量
  groups: number;
};

async function runSync(db: Queryable, aliases: string[]): Promise<AutoWhitelistResult> {
  const targets = await selectWhitelistableAliases(db, aliases);
  if (targets.length === 0) return { aliases: [], groups: 0 };

  const groups = await db.query<{ id: number; allowed_model_aliases: string | null }>(
    "SELECT id, allowed_model_aliases FROM `groups` WHERE auto_whitelist_models = 1 AND enabled = 1 AND deleted_at IS NULL",
  );

  const written = new Set<string>();
  let updated = 0;
  for (const group of groups) {
    const current = parseAllowedModelAliases(group.allowed_model_aliases);
    // 别名大小写在不同渠道/历史数据里可能不一致（MySQL 默认排序规则还是大小写不敏感），
    // 按小写比较避免追加一条只差大小写的重复项。
    const existingKeys = new Set(current.map((alias) => alias.toLowerCase()));
    const added = targets.filter((alias) => !existingKeys.has(alias.toLowerCase()));
    if (added.length === 0) continue;
    for (const alias of added) written.add(alias);
    await db.execute("UPDATE `groups` SET allowed_model_aliases = ? WHERE id = ?", [
      stringifyAllowedModelAliases([...current, ...added]),
      group.id,
    ]);
    updated += 1;
  }

  return { aliases: [...written].sort(), groups: updated };
}

// 批量添加模型会并发发起多个创建请求，而本逻辑是「读白名单 → 追加 → 写回」，
// 两个请求在 await 之间交错就会后写覆盖前写、丢掉刚加的别名，故走进程内串行队列。
const enqueue = createSerialQueue();

// 把若干别名补进所有开启「自动接收新模型」的用户组白名单。
// 只做并集追加，绝不覆盖组已有白名单；已有该别名的组不写库（幂等）。
// 传入 tx 时复用调用方事务（由调用方保证串行），否则入队执行。
export async function syncAutoWhitelistAliases(
  aliases: string[],
  tx?: TransactionContext,
): Promise<AutoWhitelistResult> {
  if (tx) return runSync(tx, aliases);
  return enqueue(() => runSync(gatewayDb, aliases));
}
