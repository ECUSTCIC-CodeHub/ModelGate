# ModelGate API 文档

## 概述

ModelGate 是一个 LLM 网关，提供 OpenAI 兼容的 API 端点，支持用户管理、配额控制和多渠道路由。

**Base URL:** `http://your-domain:3000`

## 构建版本

通过 `MODELGATE_EDITION` / `NEXT_PUBLIC_MODELGATE_EDITION` 在构建时选择版本：

| 版本 | 取值 | 功能范围 |
|:---|:---|:---|
| 完整版 | `full`（默认） | 包含 OIDC、周期配额、系统公告、接入指南通知、兑换码等完整功能 |
| 精简版 | `lite` | 不包含 OIDC、周期配额、系统公告、接入指南通知、Webhook 回调、兑换码；相关页面不渲染，相关 API 功能不可用或忽略对应字段 |

> 精简版保持与完整版相同的数据库结构，便于不同制品切换。精简版行为差异：

- OIDC 授权、回调、绑定、解绑等接口返回 404，`GET /api/auth/oidc/status` 固定返回 `oidc_enabled: false`、`password_login_enabled: true`。
- 系统公告接口返回 404，公告管理接口返回 404，系统设置中的 `announcement_content` 和 `announcement_display_count` 不返回实际值，更新时忽略。
- 接入指南通知接口返回 404，系统设置中的 `access_guide_notice` 不返回实际内容，更新时忽略。
- Webhook 回调接口返回 404，系统设置中的 `webhook_secret` 不返回实际内容，更新时忽略。
- 用户和用户组的周期配额字段不参与创建/更新和配额校验，网关不维护周期用量，也不返回周期配额响应头。
- 渠道的周期配额字段在精简版中不参与创建/更新和配额校验，不返回渠道周期配额响应头。
- `reset_usage: "period"` 返回 404；`reset_usage: "all"` 在精简版中只重置总用量。
- OIDC 设置和用户组 OIDC Claim 映射字段在精简版中不参与创建/更新；已有数据库值会保留，切回完整版后仍可使用。
- 兑换码相关管理/兑换接口返回 404，兑换码页面不渲染。

> 完整版另有「运行时功能开关」：`redeemCode` 默认开启，管理员可通过 `PUT /api/admin/settings` 的 `runtime_features` 关闭。关闭后兑换码管理/兑换接口返回 404、菜单入口隐藏，已生成的兑换码与已发放额度数据保留，重新开启即恢复。普通用户侧的「兑换码」菜单仅在已持有定向额度时出现。

## 数据库配置

通过环境变量选择数据库驱动，支持 SQLite（默认）和 MySQL。

### SQLite（默认）

SQLite 数据库文件位于 `data/gateway.db`，启动时自动创建。无需额外配置。

### MySQL

设置 `DB_DRIVER=mysql` 后，需配置以下连接参数：

| 环境变量 | 默认值 | 说明 |
|:---|:---|:---|
| `DB_DRIVER` | `sqlite` | 数据库驱动，可选 `sqlite` 或 `mysql` |
| `MYSQL_HOST` | `localhost` | MySQL 主机地址 |
| `MYSQL_PORT` | `3306` | MySQL 端口 |
| `MYSQL_USER` | `root` | MySQL 用户名 |
| `MYSQL_PASSWORD` | （空） | MySQL 密码 |
| `MYSQL_DATABASE` | `modelgate` | 数据库名 |
| `MYSQL_POOL_SIZE` | `10` | 连接池大小 |
| `MYSQL_QUEUE_LIMIT` | `200` | 连接池排队上限，超过后新请求立即失败 |
| `MYSQL_ACQUIRE_TIMEOUT_MS` | `5000` | 等待空闲连接的硬超时（毫秒） |
| `MYSQL_LOCK_WAIT_TIMEOUT_SECONDS` | `5` | 行锁等待上限（秒） |

`MYSQL_POOL_SIZE + MYSQL_QUEUE_LIMIT` 为可同时等待数据库的连接总额度（默认 `210`）。
超出额度或等待超过 `MYSQL_ACQUIRE_TIMEOUT_MS` 时，网关类接口（`/api/v1/*`、`/api/ollama/*`）
按 `503` 返回并带 `Retry-After: 2`，客户端应退避重试而不是当作永久失败。
该映射只覆盖连接池容量类错误（排队已满、取连接超时），SQL 执行失败仍按其它错误处理。

MySQL 模式下启动时自动建表和初始化默认数据。两种驱动共享相同的业务逻辑和数据结构。

### 日志保留

网关每次请求都会写入 `logs` 表，按保留天数自动清理旧日志，避免表无限膨胀。保留天数在「系统设置 → 日志保留」中配置（设置键 `log_retention_days`），默认 0 表示不清理；设为正数按天数自动清理（合法范围 0-3650）。是否启用**定时**自动清理由独立开关 `log_auto_cleanup_enabled` 控制（默认关闭）：关闭时即使设置了保留天数也不会自动删除，只能通过「立即清理」手动触发。开启该开关时若保留天数为 0，设置接口返回 400「开启定时清理前需先设置保留天数」；校验的是**合并后**的值，因此同一次请求里同时提交 `log_retention_days=7` 与 `log_auto_cleanup_enabled=true` 是合法的。

公告邮件发送会在 `email_send_log` 表逐封记录发送成败（用于失败补发），该表复用同一个 `log_retention_days` 保留策略自动清理，避免长期运行实例数据库膨胀。注意：超过保留期的失败记录会被自动删除，之后无法再经「重发失败邮件」补发，因此请将日志保留天数设置得不小于预计处理失败邮件的间隔。清理任务与 `logs` 表共用同一调度（启动 1 分钟后首清、每 6 小时一次、分批删除）。

管理员仪表盘的累计总量（总请求数、总 Token、失败/限流/重试请求）独立维护在 `stats` 表，删除日志不影响这些累计值；平均延迟、近 24 小时趋势、Top 模型/渠道等仍基于 `logs` 实时聚合，仅反映保留窗口内的数据。

清理任务在数据库初始化后启动，启动 1 分钟后执行一次首清，之后每 6 小时执行一次；每次按 5000 条分批删除，批次间短暂让出，避免阻塞网关写入。首次启动会从现有日志全量回填 `stats` 计数。

## 时间与时区

所有时间字段统一以 **UTC** 存储（数据库列为无时区的 DATETIME，应用层约定按 UTC 解释），API 响应中以 ISO 8601 带时区后缀返回（如 `2026-07-23T06:00:00.000Z`），前端按浏览器本地时区显示。

- **存储**：MySQL 通过连接会话 `SET time_zone='+00:00'` 让 `CURRENT_TIMESTAMP`/`NOW()`/`DEFAULT CURRENT_TIMESTAMP` 返回 UTC；应用层写入统一使用 UTC 裸串。
- **显示**：前端拿到带 `Z` 的 ISO 串，由浏览器自动换算成本地时区墙上时间，无需额外配置。
- **绝对时刻类字段**（`created_at`、`expires_at`、`period_reset_at`、`deleted_at`、`last_used_at`、`updated_at` 等）按 UTC 存储并以带时区 ISO 输出。
- **渠道时段限制**（`time_restrictions`）：JSON 内的 `start`/`end` 存储为 UTC 时分，`days` 同步按 UTC 星期存储。配置时管理员在编辑器选择目标时区（默认浏览器时区），输入的墙上时间按所选时区转 UTC 落库；运行时按 UTC 墙上时间判断，不依赖服务器时区。访问者浏览器看到的时段按各自时区换算显示。

> **跨零点语义变更**：`end < start` 的时段现在按「前一日 → 次日凌晨」连续解释（`22:00-06:00` 勾周一 = 周一 22:00 至周二 06:00），与分时倍率共用 `lib/shared/time-window.ts` 的同一份判定。此前该场景的凌晨段按「当天」判定，即同一份 JSON 的凌晨可用区间现在**向后顺延了一天**（从「当天 00:00 起」变成「次日 00:00 起」）。升级后请核对存量 `end < start` 时段：若要维持原来的生效时间，需把该时段的 `days` 整体前移一天；重新保存同一份配置不会改变判定。`start === end` 的时段（历史脏数据）现在恒不命中，整份配置都无法解析时该渠道判定为不可用并打告警日志，请改成 `00:00-23:59` 之类的有效区间。

> **升级存量数据**：从旧版本（按 Asia/Shanghai 墙上时间存储）升级到统一 UTC 时，需运行迁移工具转换存量数据，否则显示与判断会整体偏移约 8 小时。在部署目录执行（迁移前务必备份数据库）：
>
> ```bash
> node --experimental-strip-types scripts/migrate-tz.ts --dry-run  # 预览影响范围
> node --experimental-strip-types scripts/migrate-tz.ts            # 实际执行
> ```
>
> 迁移工具内置幂等标记（`settings.tz_utc_migrated`）和进行中保护（`tz_utc_migrating`）：重复执行会自动跳过；若上次迁移中途失败留下进行中标记，重跑会被拒绝（此时部分列可能已偏移，需从备份恢复后重新执行）。MySQL 下 `logs` 等大表为单条全表 UPDATE，迁移期间会锁表，建议停服执行。

## 多档重置周期

周期配额支持**同时配置多个重置周期**（如同时限制日额度、周额度、月额度），任一周期超出即拒绝请求。用户、用户组、渠道、模型、兑换码均支持该字段。

**存储与语义**

- 字段名统一为 `period_cycles`，JSON 数组，按 TEXT 存储。
- **滚动窗口语义**：周期按秒数计算，重置锚点是上一次重置时刻（或首次用量时刻），不与自然日/自然周对齐。这与原有单周期 `quota_period` 的行为一致。
- `quota_tokens` / `quota_requests` 三态：`null` 留空表示**继承上游**（用户上继承用户组；组/渠道/模型/兑换码没有上游，等价于不限制）、`-1` 表示**显式不限制**并覆盖上游、`>= 0` 为该周期的额度。
- 每档独立累计用量与独立重置，互不影响。

**请求字段**

| 字段 | 类型 | 必填 | 默认 | 说明 |
|:---|:---|:---|:---|:---|
| seconds | int | 是 | — | 周期秒数，范围 60 ~ 3153600000（100 年） |
| quota_tokens | int/null | 否 | null | 该周期内 Token 额度上限；null 留空表示继承，-1 表示不限制 |
| quota_requests | int/null | 否 | null | 该周期内请求额度上限；null 留空表示继承，-1 表示不限制 |

最多 8 档；`seconds` 重复的档位会被拒绝。两项额度都为 `null` 的档位合法，表示「该周期不动上游配置」。

```json
{
  "period_cycles": [
    { "seconds": 86400, "quota_tokens": 1000000, "quota_requests": 1000 },
    { "seconds": 604800, "quota_tokens": 5000000, "quota_requests": null }
  ]
}
```

提交空数组表示清空所有周期档（等价于不启用周期配额）。字段整条缺省或为 `null` 表示不修改周期档（沿用原值）。

**`null` 与缺省的区别按接口语义区分，调用方需注意**：新建类接口（`POST`）里两者等价，都表示「本次没有周期档」；编辑类接口（`PUT`）里缺省 = 保持原值、`null`/`[]` = 清空。档位内的额度只接受整数、`-1` 或 `null`，传字符串（如 `"1000"`）或小数会直接返回 400，避免被隐式转换后语义漂移。

**用户级覆盖组周期档**（`PUT /api/admin/users/{id}`、`POST /api/admin/users`）

用户的周期档按 `seconds` 与用户组的档位逐档合并，因此同一个用户既能继承组档、也能只覆盖其中一侧额度：

| 用户档写成 | 含义 |
|:---|:---|
| `{ "seconds": 86400, "quota_tokens": null, "quota_requests": null }` | 该周期不动组档（组有这一档就沿用组档额度，组没有就是不限制） |
| `{ "seconds": 86400, "quota_tokens": -1, "quota_requests": -1 }` | 该周期不限制，覆盖组档 |
| `{ "seconds": 86400, "quota_tokens": 900000, "quota_requests": null }` | 只覆盖 Token，请求额度仍沿用组档 |

- **留空原样落库为 `null`，服务端不会把组档额度抄进用户档。** 组档额度只在读取时按 `seconds` 逐侧让位，因此组后续放宽、收紧、删除该周期都立即对该用户生效。想把某侧钉死，就写 `-1` 或具体数值。
- 开着继承时，唯一会把留空落成 `-1` 的情况：组上没有对应 `seconds` 的档位。那时留空既无上游可继承、又说不清含义，落成 `-1` 才是一条明确的「不限制」。新建与编辑两条路径口径完全一致。关掉「继承用户组周期配额」总开关后没有上游可继承，留空侧的落库形态见下一节。
- 用户档一旦带显式额度，该周期的运行时计数记在用户自有档上并从 0 起算，不搬组档的历史用量；组档中未被用户覆盖的周期记在 `group_period_cycles`。只覆盖一侧时（例如只填 Token），另一侧仍沿用组档，两套计数都参与判定，`periods` 里该周期同样只出现一条，`used_*` 取两套计数中较大的一侧。
- 两侧都留空、且组里有同 `seconds` 档位时，这一档的额度与计数都归组档（`group_period_cycles`），自有档那条不参与判定也不累计用量；`periods` 里该周期只出现一条。
- 把某档从 `-1`/数值改回两侧留空（即「交回组档」）时，该档的两套计数（`period_cycles` 与 `group_period_cycles`）一并归零，重新按组档从 0 起算 —— 否则显式不限制期间累积的用量会在切回继承的瞬间把用户顶过组档额度。
- `-1` 档位照常累计用量（用量是事实），只是不构成判定限制。关掉「继承用户组周期配额」总开关后，留空档位没有上游可继承，同样按不限制处理并照常累计用量。
- 组档、渠道档、模型档没有上游可继承：留空的额度在判定上不构成限制，`POST /api/admin/users` 与 `PUT /api/admin/users/{id}` 是唯一会做「留空转 -1」的对象。
- 两边都未配置的常见周期（每小时 / 每日 / 每周 / 每月）以额度为 `null` 的占位档出现在 `periods` 中（`id` 形如 `unconfigured-86400`），仅用于展示与让管理员显式写 `-1`；它们不参与判定、不累计用量。

**周期配额总开关 `inherit_group_periods`**（`POST /api/admin/users`、`PUT /api/admin/users/{id}`，布尔，缺省 `true`）

用于「一次性关掉这个用户与用户组周期档的全部关系」，避免逐个周期填 `-1`。

- `true`（默认）：正常继承组周期档，行为与上面的逐档合并一致。
- `false`：组周期档**整体不参与**该用户的判定、计费与展示。用户自有档照旧生效，档位里的留空侧与 `-1` 一样按不限制处理，并照常累计用量。
- **留空的落库形态分两种，不要混为一谈**：
  - 新建（`POST`）或关闭期间**新提交**的留空档，没有上游可继承，落库固化为 `-1`；
  - **存量**档位里还在「继承」形态的留空侧，在关闭时一并固化成 `-1`，避免界面上关了开关、读取时仍挂在组档上；
  - 唯一保留 `null` 的情形是「两侧都留空、且用户组仍提供同 `seconds` 的档位」：那是货真价实的「跟着组走」，重新打开继承后会重新指向组档。
  也就是说，同一行数据里 `null` 与 `-1` 对外都表现成「不限制」，但前者表示仍跟随组档、后者表示已显式固化。
- 关闭时按 `now` 顺带推进一次已过期的窗口锚点：固化会让原本不参与计费的档位进入计费键空间，若锚点已过期，下一次计费会把 `used_*` 归零、重新开窗。把推进提前到「关闭」这一刻，行为与「窗口本来就该换了」一致，不会因为点了一下开关就额外发放一份额度。仍在有效期内的窗口锚点与 `used_*` 原样保留。
- 重新打开开关后按逐档合并生效。注意关闭期间被固化为 `-1` 的档位**不会**自动恢复成继承：`-1` 是显式值，保持显式才是可预测的，要重新继承请把这些档位的额度改回留空。
- 关闭期间组档的继承计数（`group_period_cycles`）不再累加，残留计数会随「关闭」这个动作立即清掉，不必等下一次计费；重新打开后从 0 起算，不会突然被关闭期间的历史用量压住。
- 组以后新增周期档不会套用到关闭了该开关的用户，这是它相对逐档 `-1` 的主要价值。
- 存量行该列为 `NULL` 时按 `true` 处理。
- 管理端列表与 `GET /api/user/quota` 都会回传该字段；被关闭的用户在列表里 `group_period_cycles` 回传 `null`。

时间字段有两种形态：响应里的 `periods[].reset_at` 会统一规范化为 ISO 8601（如 `2026-05-01T00:00:00.000Z`）；而请求/响应中 `period_cycles` 这个 **JSON 字符串**内部保留裸 UTC 形态 `YYYY-MM-DD HH:MM:SS`，前端需自行解析该字符串。

> `period_cycles` 列是**定义与运行时状态的合并存储**（`seconds`/额度上限 + `used_*`/`reset_at`）。提交时写入的是定义值：字段缺席则原样沿用原值；显式提交（含空数组）时服务端按 `seconds` 把已有档位的运行时状态保留下来，因此管理员修改额度不会清空用户已消耗的量、也不会重新锚定窗口。要读取实时用量请以 `periods` 为准。

**与旧单档字段的关系**：`quota_period` / `period_quota_tokens` / `period_quota_requests` / `period_used_*` / `period_reset_at` 这组标量列是改造前的单档实现。启动时会做**一次性自动迁移**：旧周期与旧额度都有效、且 `period_cycles` 为空的 `users` / `groups` / `channels` / `models` 行，会被转换成一条 `seconds` 等于旧 `quota_period` 的档位写入 `period_cycles`，已用量与重置锚点一并带入。迁移是幂等的（迁移后 `period_cycles` 非空，不再命中）。

迁移后判定与展示都以 `period_cycles` 为准，**旧列保留在库中仅供回滚**，不再参与限额判定。因此不必手工重建存量配置；如需调整，直接编辑周期档即可。

> 旧列已全部停止写入与读取：`quota_period` / `period_quota_tokens` / `period_quota_requests` / `period_reset_at` 不再被任何业务代码路径写入，也不再参与限额判定或展示，唯一的业务消费者是启动时的一次性迁移（`migrateLegacyPeriodCycles`）。读取侧原有的兜底折算逻辑（`resolveStoredPeriodCycles`）已删除，因此 `period_cycles` 为空的行不会回退到旧单档配置。时间归一化脚本仍会把 `period_reset_at` 当作普通时间列做格式规范化，不读取其取值参与任何判定。
>
> 例外是渠道与模型的 `period_used_tokens` / `period_used_requests`：它们是「总请求配额 / 总 Token 配额」（`quota_requests` / `quota_tokens`）的累计计数器，仍在随请求累加并参与判定，在配额响应中以 `used_*` / `remaining_*` 展示。
>
> 用户行与用户组行已完全不再使用这组旧列。用户面响应（登录、刷新、`GET /api/dashboard/profile`）会对用户对象做脱敏，其中一并剔除这组旧列，因此不会出现旧字段。仅管理接口中直接展开数据库行（`SELECT *`）的响应仍可能原样带出旧列，但仅为回滚参考，不代表任何生效配置。

**响应字段**

响应中以 `periods` 数组逐档给出当前状态（旧单档标量字段已不再输出）：

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| id | string | 档位标识（同一对象内唯一；占位档为 `unconfigured-<seconds>`，不会为空） |
| period_seconds | int | 周期秒数 |
| period_label | string | 周期可读文案，如「每日」「每 2 小时」 |
| quota_tokens / quota_requests | int/null | 该档额度上限：`-1` 表示不限制，`null` 表示该周期未配置（继承且上游无配置） |
| used_tokens / used_requests | int | 当前周期已用量 |
| remaining_tokens / remaining_requests | int/null | 当前周期剩余量，额度为 `-1` 或 `null` 时为 `null` |
| reset_at | string/null | 该档下次重置时间 |

```json
{
  "periods": [
    {
      "id": "c1",
      "period_seconds": 86400,
      "period_label": "每日",
      "quota_tokens": 1000000,
      "quota_requests": 1000,
      "used_tokens": 12,
      "used_requests": 3,
      "remaining_tokens": 999988,
      "remaining_requests": 997,
      "reset_at": "2026-05-01T00:00:00.000Z"
    }
  ]
}
```

> 存量数据兼容：旧版本写入的单周期标量字段（`quota_period` 等）已不再被写入与读取，只在启动时被**一次性迁移**成一条周期档（见上文「与旧单档字段的关系」），迁移后判定与展示都以 `period_cycles` 为准。读取时没有折算兜底，旧字段也不再出现在响应中；旧列保留在库中仅供回滚参考，不再参与限额判定。

> 精简版不支持该字段，提交会被忽略，响应中 `periods` 为 `[]`。

网关在状态码 200 的响应头中按档输出周期余量，档位标识为空或不存在时省略该头：

```text
X-Period-Quota-Tokens-<id>: <remaining>
X-Period-Quota-Requests-<id>: <remaining>
X-Channel-Period-Quota-Tokens-<id>: <remaining>
X-Channel-Period-Quota-Requests-<id>: <remaining>
X-Model-Period-Quota-Tokens-<id>: <remaining>
X-Model-Period-Quota-Requests-<id>: <remaining>
```

> 为兼容既有客户端，仅当只配置了一个周期档时，仍会额外输出不带档位后缀的旧版头 `X-Period-Quota-Tokens` 等。

## 分时倍率

支持按**时段指定倍率**：命中时段的请求按该档倍率计费，未命中时段沿用基础倍率（`token_multiplier` / `request_multiplier`）。

**字段**：`multiplier_schedules`，JSON 数组，按 TEXT 存储。渠道（`channels`）与模型（`models`）各自持有一份，结构完全相同。

| 字段 | 类型 | 必填 | 默认 | 说明 |
|:---|:---|:---|:---|:---|
| days | int[] | 是 | — | 生效星期，1（周一）~ 7（周日），不可为空 |
| start | string | 是 | — | 开始时间，`HH:MM`，按 UTC 解释（接口口径；管理端编辑器按浏览器时区填写，保存时自动换算） |
| end | string | 是 | — | 结束时间，`HH:MM`；`end < start` 表示跨零点（凌晨段归前一日）；`end` 写 `00:00` 表示到当日 24:00 结束；`start` 不可等于 `end` |
| token_multiplier | number/null | 否 | null | 该时段的 Token 倍率，null 表示该维度沿用下层倍率（渠道档没有下层，即基础倍率） |
| request_multiplier | number/null | 否 | null | 该时段的请求倍率，null 表示该维度沿用下层倍率（渠道档没有下层，即基础倍率） |

最多 20 档。

```json
{
  "multiplier_schedules": [
    { "days": [1, 2, 3, 4, 5], "start": "00:00", "end": "08:00", "token_multiplier": 0.5, "request_multiplier": null }
  ]
}
```

**判定规则**

- 时段按 **UTC 墙上时间**解释，与渠道时段限制 `time_restrictions` 同一口径；`days` 同样按 UTC 星期判断。**接口与落库口径是 UTC**；管理端编辑器按设置者浏览器的本地时间展示与填写，载入时 UTC→本地、提交前本地→UTC（与「过期时间」同一套处理），换算会同时平移星期：东八区填本地 `00:00-08:00` 勾周五，落库为前一天（周四）`16:00-00:00`。换算与渠道「限制时段」共用同一套工具（`lib/shared/timezone.ts`，按 IANA 时区与 Intl 规则解析）；档位是每周循环的，换算以当前时刻为参考解偏移，因此夏令时切换前后同一档位仍会差 1 小时。换算以**保存当天（UTC 日）**为参考日：若保存当天恰逢该时区的夏令时跳表日、且填写的时分正好落在被跳过的那一小时里（如纽约 3 月第二个周日 `02:00-03:00`），换算无解，管理端会提示调整并 **拒绝保存**，不会把墙上时间当 UTC 静默落库。
- 命中判定为闭区间 `[start, end]`（含两端）；相邻时段在端点会同时命中，靠「按数组顺序取第一档」消歧。
- 跨零点窗口（`end < start`）的凌晨段归属**前一日**的 `days`：`22:00-06:00` 勾选周一，则周一 22:00 至周二 06:00 都在窗口内，无需额外勾选周二。该判定与渠道时段限制 `time_restrictions` 共用 `lib/shared/time-window.ts` 的同一份实现，两处口径一致。
- 多档同时命中时，按数组顺序取**第一个**命中的档位。
- 该档位未填写的维度沿用下层倍率，不是相乘；模型档的下层是渠道档，没有渠道档时才是基础倍率。
- 分时倍率是**覆盖**基础倍率，不是叠加：命中即用该档值替换基础值。
- 提交空数组表示清空所有时段，全部请求使用基础倍率。

**渠道侧与模型侧的叠加顺序**

同一请求同时可能命中渠道档与模型档，最终倍率按下面的顺序逐步覆盖（每一层都只覆盖自己填了的维度）：

1. 基础倍率：模型 `token_multiplier` / `request_multiplier`；
2. 渠道分时档命中 → 覆盖基础倍率；
3. 模型分时档命中 → 覆盖为模型档的倍率（渠道档的结果只在模型档未填写的维度上保留）。

也就是说**模型档优先级高于渠道档**。渠道管一批模型的默认价，模型侧配的是这个模型的特殊价，两处都配时以更具体的模型设置为准；模型侧只填了一个维度时，另一个维度仍取渠道档。

渠道档仍然解决「一次配置管一批模型」：模型侧不配分时倍率时，渠道配一次即可给整条线的模型定同一份时段价，改价只需改渠道。

渠道档与模型档各自独立解析，互不影响对方的命中判定：渠道未命中时模型档照常生效，模型未命中时渠道档照常生效。

未命中任何分时档位时一律沿用基础倍率，命中但某维度留空时该维度继续沿用下层的值。

**响应字段**：`GET /api/user/model-quotas` 每项额外返回

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| channel_quota_mode | enum | 所属渠道的配额模式（`follow_group` / `bypass_group` / `independent` / `dual`），用于判断用户限额是否被渠道侧跳过；不包含渠道配额数值 |
| effective_token_multiplier | number | 当前时刻实际生效的 Token 倍率 |
| effective_request_multiplier | number | 当前时刻实际生效的请求倍率 |
| multiplier_schedule_applied | bool | 当前是否命中分时档位（渠道级或模型级任一命中即为 true）；只表示此刻的命中状态，不用于决定「分时」标签是否显示 |
| multiplier_schedules | object[] | 模型级分时档原样数组（`days`/`start`/`end` 为 UTC），供前端按浏览者时区在「分时」标记的悬浮里逐档列出时段与倍率 |
| channel_multiplier_schedules | object[] | 渠道级分时档原样数组，口径同上 |

> 渠道级与模型级的倍率通过同一个解析函数逐层覆盖，计费与 `effective_*` 展示永远同口径，不会出现「界面显示与实扣不一致」。

**前端展示口径**

管理端与用户端的三处界面都只打**生效倍率**，基础倍率放在次要位置（列表行在下一行小字号，卡片与其他位置并列显示，管理端不再提供悬浮来源说明），避免「显示值和配置值对不上」被当成 bug：

- 生效倍率是主数值（`/dashboard/models` 还按它排序）；只要配了分时档，旁边就一直带一个「分时」标记，标记本身只写这两个字，具体时段与倍率放悬浮（见下条），且不随此刻是否命中而增减。
- `/dashboard/channels` 的模型映射列表与卡片（管理员配置）：显示的同样是生效倍率，下一行始终给出基础倍率便于对照。
- `/dashboard/models`（用户视角）：列表视图把「分时」标记挂在**倍率列**上，按维度判——只有 Token 配了档位就只标 Token 列，不连带标请求列；多渠道展开后逐渠道跟随各自的档位再标一次，卡片视图则在倍率 chip 组里放一个整行标记。
- 只要模型（或所属渠道）配了分时档，列表与卡片上就**一直**带一个「分时」标记，与此刻是否处于分时时段无关；标签只做标记，**悬浮**后逐档列出时段与倍率，形如：

  ```text
  模型级：
  · 周一至周五 08:00–14:00 · Token 1.5x
  · 每天 22:00–次日 06:00 · 请求 2x
  时间按你的浏览器时区（Asia/Shanghai）显示；模型级优先，同层多档命中取最上面一档。
  ```

  时间按浏览者浏览器时区换算，与编辑器输入口径一致；多渠道时档位相同的渠道归为一段并在段首标出渠道名，档位不同则各自成段；`start` 等于 `end` 的非法档位显示「时段配置无效」。
- 分时倍率编辑器：时分按浏览器时区填写并在说明里标出当前时区（如 `Asia/Shanghai`），保存时自动换算为 UTC 入库，回填时再换回墙上时间，不需要手动按 UTC 换算。多档同时命中时按数组顺序取第一档，被上方档位（含多档拼起来）整段覆盖时段的档位直接标红提示「永远不会生效」，避免排了半天发现改了价没变化。判定逐分钟与网关的命中顺序对齐：由于命中判定是闭区间，相邻两档端点只差一分钟（如 `06:00` 与 `06:01`）也算拼上、中间没有空档。还没填完的档位（未选星期、两个维度都留空，落库时会被丢弃）既不参与「盖住别人」的判定，也不会被标红；时间非法或开始等于结束时保存会被服务端直接拒绝，这类草稿同样不参与判定。标红按墙上时间判定即可：整段平移是双射，档位之间的覆盖关系不变（`scripts/verify-time-window-tz.mjs` 逐分钟校验该不变性）。

> 精简版不支持该字段，渠道与模型上的提交都会被忽略，倍率始终等于基础倍率。

## 认证方式

### Web 认证

管理后台和仪表盘接口使用 JWT Bearer Token 或 HTTP-only Cookie：

```
Authorization: Bearer <access_token>
```

通过 `/api/auth/login` 或 `/api/auth/register` 获取 Token。

### API Key 认证

网关端点（`/api/v1/*` 和 `/api/ollama/*`）使用 API Key：

```
Authorization: Bearer sk-gw-xxxxx
```

或

```
x-api-key: sk-gw-xxxxx
```

也支持通过 query 参数传递，适用于无法自定义请求头的客户端：

```
?token=sk-gw-xxxxx
```

或

```
?api_key=sk-gw-xxxxx
```

请求头方式优先级更高，也更推荐；query 鉴权会被所有支持 API Key 的端点识别，包括 `/api/v1/*`、`/api/ollama/*` 以及下文列出的只读用户接口。

**API Key 不是账号凭据。** 它只用于调用模型与查询自己的只读用量数据，不能用于任何凭据读写、账号设置或账号级动作。这类接口（密钥管理、兑换码核销、DSH 授权、修改密码、OIDC 绑定、个人设置、以及管理端所有写操作与明文密钥读取）一律只接受 Web 会话，用 API Key 调用返回 403（管理端写操作的提示文案为 `管理端写操作不接受 API Key，请使用网页登录后操作`）：

```json
{
  "error": {
    "message": "该接口涉及账号凭据，请使用网页登录后操作",
    "type": "invalid_request_error",
    "param": "None",
    "code": "403"
  }
}
```

拒绝发生在鉴权阶段，与同源 / CSRF 校验无关：非浏览器客户端可以自行构造 `Sec-Fetch-Site`、`Origin`，因此不能靠同源校验兜底。

拒绝范围只覆盖「凭据读写 + 账号级动作」，只读查询一律保持可用，避免打断既有的脚本化调用：

| 接口 | API Key |
|:---|:---|
| `GET /api/user/quota`、`GET /api/user/model-quotas`、`GET /api/user/logs/chat` | 接受（只读、不含凭据） |
| `GET /api/dashboard/available-models` | 接受（只读，可见模型列表；DSH 客户端用 API Key 发现模型） |
| `GET /api/user/redeem`、`POST /api/user/redeem` | 不接受 |
| `GET/POST /api/user/keys`、`PUT/DELETE /api/user/keys/:id` | 不接受 |
| `POST /api/user/dsh/enroll`、`POST /api/user/dsh/authorize-confirm` | 不接受 |
| 其余 `/api/dashboard/*`（日志、汇总、个人设置、资料与密码、公告、主题偏好等） | 不接受 |
| `/api/admin/*` 的写操作（`POST` / `PUT` / `PATCH` / `DELETE`，如 `POST /api/admin/users`、`PUT /api/admin/settings`、`PUT /api/admin/channels/:id`） | 不接受（写操作能把上游地址改向、建管理员账号、覆盖 webhook secret，等于整站接管）。拒绝按请求方法在鉴权层兜底，不依赖单个路由是否记得收紧 |
| `/api/admin/*` 的 `GET` 查询（渠道、模型、用户、日志、分组、公告、发件账号等） | 接受（管理员密钥，只读） |
| `GET /api/admin/channels/:id/api-key` | 不接受（读取明文渠道密钥） |

**迁移提示：** 之前用 `Authorization: Bearer sk-gw-...` 脚本化调用上表中「不接受」的接口的用法会返回 403。这些接口没有 API Key 替代路径；脚本需要改用账号密码调用 `/api/auth/login` 换取 access token 后再带上 `Authorization: Bearer <access_token>`（或直接复用登录返回的 Cookie）。这条覆盖管理端写操作，例如批量建号、用脚本改渠道、CI 里调 admin 接口的用法。只读用量查询、管理端 `GET` 查询与 DSH 授权链路不受影响：DSH 的授权确认页是整页表单提交，本身走 Web 会话。

Ollama 兼容接口仅位于 `/api/ollama/*` 下。支持三种传递 API Key 的方式：

- 请求头：`Authorization: Bearer sk-gw-xxxxx` 或 `x-api-key: sk-gw-xxxxx`
- query：`/api/ollama/api/tags?token=sk-gw-xxxxx` 或 `?api_key=sk-gw-xxxxx`
- path：Ollama 客户端如果只能配置服务根地址、且会自行追加 `/api/version`、`/api/tags`、`/api/show`、`/api/chat` 或 `/v1/chat/completions`，可使用路径鉴权根地址：

```
http://your-domain:3000/api/ollama/sk-gw-xxxxx
```

对应路径会映射到：

```
GET  /api/ollama/sk-gw-xxxxx/api/version
GET  /api/ollama/sk-gw-xxxxx/api/tags
POST /api/ollama/sk-gw-xxxxx/api/show
POST /api/ollama/sk-gw-xxxxx/api/chat
GET  /api/ollama/sk-gw-xxxxx/v1/models
POST /api/ollama/sk-gw-xxxxx/v1/chat/completions
```

路径鉴权仅用于不支持请求头鉴权的 Ollama 客户端；常规客户端仍建议使用请求头。

### Token 失效

用户修改密码或被管理员重置密码时，该用户已签发的全部访问令牌与刷新令牌立即失效，后续使用返回 401，需要重新登录。未改密的用户不受影响。

### 请求体大小限制

非网关接口（`/api/auth/*`、`/api/admin/*`、`/api/user/*`、`/api/dashboard/*`、`/api/webhook` 等）请求体上限为 4MB，超限返回 413：

```json
{
  "error": {
    "message": "请求体过大",
    "type": "invalid_request_error",
    "param": "None",
    "code": "413"
  }
}
```

网关推理接口（`/api/v1/*`、`/api/ollama/*` 与透传入口）的请求体上限为 **50MB**，由设置项 `request_size_limit_enabled` 控制，默认开启；超限同样返回 413。上限数值是代码常量，设置页只提供开关。两者都会先用 `Content-Length` 预检，再在读取时按同一上限分块校验，因此伪造 `Content-Length` 不能绕过限制。关闭该开关后不限制请求体大小；读取设置失败时按「不限制」处理，避免设置库短暂不可用时把全部正常请求拒之门外。

网关端点（`/api/v1/*`、`/api/ollama/*`、`/api/messages`）不受该限制约束，由各自的协议适配器处理。

---

## 认证接口

### POST /api/auth/login

账号密码登录。

**认证:** 无

**请求体:**
```json
{
  "username": "admin",
  "password": "your-password"
}
```

**响应 (200):**
```json
{
  "message": "登录成功。",
  "user": { "id": 1, "username": "admin", "role": "admin" },
  "access_token": "eyJ...",
  "refresh_token": "eyJ...",
  "expires_in": 900
}
```

> 登录限流：每个 IP + 用户名组合每分钟最多 5 次尝试，超出返回 429。
>
> 用户名不存在时同样会执行一次等价的密码比较，因此无法通过响应耗时区分用户名是否存在。

---

### POST /api/auth/register

注册新账号。首个注册用户自动成为管理员。

**认证:** 无

**请求体:**
```json
{
  "username": "newuser",
  "password": "12345678"
}
```

**响应 (201):**
```json
{
  "message": "注册成功。",
  "user": { "id": 2, "username": "newuser", "role": "user" },
  "access_token": "eyJ...",
  "refresh_token": "eyJ...",
  "expires_in": 900
}
```

| 字段 | 类型 | 规则 |
|:---|:---|:---|
| username | string | 仅英文字母和数字，3-32 位 |
| password | string | 8-72 字节（UTF-8，一个汉字约 3 字节） |

---

### POST /api/auth/refresh

使用 Refresh Token 刷新 Access Token。

**认证:** 无

**请求体:**
```json
{
  "refresh_token": "eyJ..."
}
```

也可通过 `vlm-refresh-token` Cookie 自动传递。

**响应 (200):**
```json
{
  "message": "令牌刷新成功。",
  "access_token": "eyJ...",
  "refresh_token": "eyJ...",
  "expires_in": 900
}
```

---

### POST /api/auth/logout

清除认证 Cookie，退出登录。

**认证:** 无

**响应 (200):**
```json
{ "ok": true, "message": "已登出。" }
```

---

### GET /api/auth/me

获取当前登录用户信息。

**认证:** 用户

**响应 (200):**
```json
{
  "user": { "id": 1, "username": "admin", "role": "admin" }
}
```

---

### POST /api/auth/change-password

修改当前用户密码。仅在密码登录开启时可用；仅 OIDC 登录时返回 400。与 `PUT /api/dashboard/profile/password` 等价。

**认证:** 用户

**请求体:**
```json
{
  "current_password": "旧密码",
  "new_password": "新密码，8-72 字节"
}
```

**响应 (200):**
```json
{ "ok": true, "message": "密码修改成功，其他已登录会话需要重新登录。" }
```

> 复用登录限流：每个 IP + 用户名组合每分钟最多 5 次尝试，超出返回 429。该计数器与登录接口共用，因此同一分钟内登录失败次数也会计入。
> 改密成功后该用户此前签发的全部令牌立即失效。

---

### GET /api/auth/oidc/status

获取登录方式可用状态。

**认证:** 无

**响应 (200):**
```json
{
  "oidc_enabled": true,
  "oidc_button_text": "OIDC 登录",
  "password_login_enabled": true,
  "registration_enabled": true
}
```

> 精简版固定返回 `oidc_enabled: false`、`password_login_enabled: true`。

### GET /api/auth/oidc/authorize

发起 OIDC 授权流程。

**认证:** 无

**查询参数:** `bind`（可选，`1` 表示绑定模式）、`next`（可选，站内相对路径，登录成功后跳转的目标，须以 `/` 开头且不以 `//` 开头）

**响应:** 302 重定向到 OIDC 提供商授权地址。

> 必须在系统设置中配置 `public_base_url`，`redirect_uri` 固定为该值加 `/api/auth/oidc/callback`，不再根据请求 Host 推导。未配置时返回 400 与「OIDC 登录需要先在设置中配置对外服务域名 public_base_url」。

> ID token 的签名密钥（JWKS）缓存 5 分钟，同一 URI 的并发拉取共享同一次请求。若提供商轮换了签名密钥导致 `kid` 未命中缓存，会**强制刷新一次 JWKS 后重试**，避免轮换后 5 分钟内所有人无法登录。强制刷新按 URI 限流（10 秒一次）以抑制伪造 `kid` 造成的请求放大。
>
> 签名校验本身不放宽：签名不匹配、或 `kid` 刷新后仍不存在时，照常拒绝登录。另注意错误信息的差异：**缓存非空**时刷新失败会抛出「找不到签名密钥（JWKS 刷新失败：原因）」并挂上 `cause`；被限流时会注明「JWKS 强制刷新被限流，请稍后重试」，便于区分「自己触发限流」与「密钥确实不存在」；**缓存为空且首次拉取即失败**时抛出的则是原始的 `OIDC JWKS fetch failed: <状态码>`。

> 精简版返回 404。

### GET /api/auth/oidc/callback

处理 OIDC 提供商回调。

**认证:** 无

**查询参数:** `code`、`state`

**响应:** 登录成功后 302 重定向到 `/dashboard`（或 authorize 传入的 `next`），需要绑定或注册时按配置重定向到对应页面。

> 回调会通过 OIDC Discovery 的 `jwks_uri` 验证 ID Token 签名，并校验 issuer、audience、nonce 与过期时间。

> `redirect_uri` 同样取自 `public_base_url`；未配置时重定向回登录页并提示配置缺失。

> 精简版返回 404。

### GET /api/auth/oidc/bind

已登录用户发起 OIDC 账号绑定。

**认证:** 用户

**响应:** 302 重定向到 OIDC 提供商授权地址。

> 精简版返回 404。

### POST /api/auth/oidc/unbind

解绑当前用户的 OIDC 账号。

**认证:** 用户

**响应 (200):**
```json
{ "message": "OIDC 绑定已解除。" }
```

> 精简版返回 404。

---

## 管理接口 - 系统设置

### GET /api/admin/settings

获取系统设置。

**认证:** 管理员

**响应 (200):**
```json
{
  "message": "系统设置获取成功。",
  "data": {
    "registration_enabled": 1,
    "password_login_enabled": 1,
    "upstream_retry_enabled": 1,
    "upstream_retry_max_attempts": 3,
    "upstream_retry_same_channel": 0,
    "upstream_retry_status_codes": [401, 402, 403, 429],
    "upstream_circuit_breaker_enabled": 1,
    "oidc_enabled": 0,
    "oidc_issuer_url": "",
    "oidc_client_id": "",
    "oidc_client_secret": "",
    "oidc_scopes": "openid profile email",
    "oidc_auto_register": 1,
    "oidc_button_text": "OIDC 登录",
    "public_base_url": "",
    "announcement_content": "",
    "access_guide_notice": "",
    "webhook_secret": "",
    "upstream_sync_enabled": 0,
    "upstream_sync_interval_minutes": 60,
    "cors_enabled": 0,
    "icp_filing_number": "",
    "public_security_filing_number": "",
    "theme_color": "",
    "feedback_url": "",
    "repo_name": "",
    "model_fallback_enabled": 0,
    "model_fallback_alias": "",
    "quota_fallback_enabled": 0,
    "quota_fallback_alias": "",
    "default_model_is_public": 1,
    "model_brand_groups": "",
    "runtime_features": { "redeemCode": true }
  }
}
```

### PUT /api/admin/settings

更新系统设置。

**认证:** 管理员

**请求体:**
```json
{
  "registration_enabled": true,
  "password_login_enabled": true,
  "upstream_retry_enabled": true,
  "upstream_retry_max_attempts": 3,
  "upstream_retry_same_channel": false,
  "upstream_retry_status_codes": [401, 402, 403, 429],
  "upstream_circuit_breaker_enabled": true,
  "oidc_enabled": true,
  "oidc_issuer_url": "https://idp.example.com",
  "oidc_client_id": "modelgate",
  "oidc_client_secret": "secret",
  "oidc_scopes": "openid profile email",
  "oidc_auto_register": true,
  "oidc_button_text": "OIDC 登录",
  "public_base_url": "https://your-domain.com",
  "announcement_content": "# 欢迎",
  "access_guide_notice": "## 自动配置工具\n\n```bash\nnpx cic-ai-config-helper\n```",
  "webhook_secret": "your-webhook-secret",
  "cors_enabled": false,
  "ua_restrictions": "[]",
  "log_retention_days": 0,
  "log_auto_cleanup_enabled": 0,
  "upstream_sync_enabled": false,
  "upstream_sync_interval_minutes": 60,
  "request_size_limit_enabled": true,
  "theme_color": "#00518f",
  "feedback_url": "https://cnb.cool/{repo}/-/issues/new/choose",
  "repo_name": "ecustcic/ModelGate",
  "model_status_light_1_hours": 1,
  "model_status_light_2_hours": 2,
  "model_status_light_3_hours": 3,
  "top_users_visible": true,
  "overview_global": true,
  "vision_fallback_enabled": false,
  "vision_fallback_alias": "",
  "model_fallback_enabled": false,
  "model_fallback_alias": "",
  "quota_fallback_enabled": false,
  "quota_fallback_alias": "",
  "default_model_is_public": true,
  "model_brand_groups": "[{\"label\":\"深度求索\",\"pattern\":\"deepseek*\"}]",
  "runtime_features": { "redeemCode": true }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| registration_enabled | boolean | 是否允许注册 |
| password_login_enabled | boolean | 是否允许密码登录 |
| upstream_retry_enabled | boolean | 是否开启上游自动重试（上游返回 `upstream_retry_status_codes` 中的状态码或任意 5xx 时换渠道）；仅影响上游报错后的换渠道，预检失败的换渠道始终生效 |
| upstream_retry_max_attempts | 1-10 | 最大重试次数，只统计真正打到上游的次数；渠道配额不足、并发已满、熔断等预检失败不消耗次数 |
| upstream_retry_same_channel | boolean | 没有其他渠道时是否对当前渠道重试（429 场景） |
| upstream_retry_status_codes | int[] | 全局触发换渠道的状态码列表，元素取值 400-599，去重升序；5xx 无条件生效。留空或 `null` 时用内置默认 401/402/403/429。同一份列表也决定 `4xx` 是否计入熔断，保证「换渠道」与「计熔断」口径一致。生效列表按「模型级 `retry_status_codes` → 渠道级 `retry_status_codes` → 全局 `upstream_retry_status_codes` → 内置默认 401/402/403/429」依次回落 |
| upstream_circuit_breaker_enabled | boolean | 是否开启上游熔断 |
| oidc_enabled | boolean | 是否开启 OIDC 登录 |
| oidc_issuer_url | string | OIDC Issuer URL |
| oidc_client_id | string | OIDC Client ID |
| oidc_client_secret | string | OIDC Client Secret；返回时会以 `••••••••` 掩码展示 |
| oidc_scopes | string | OIDC scopes，默认 `openid profile email` |
| oidc_auto_register | boolean | 是否允许 OIDC 首次登录自动创建用户 |
| oidc_button_text | string | 登录页 OIDC 按钮文案 |
| oidc_group_expire_days | int | OIDC 身份组有效期（天，0-3650，默认 30）；通过 Claim 匹配到的身份组在该有效期内未重新登录确认则自动过期并回退默认组，设为 0 关闭自动过期 |
| public_base_url | string | 对外服务域名（须为 `http(s)://` 绝对地址）；启用 OIDC 登录前必须配置，用于生成固定的 `redirect_uri` |
| announcement_content | string | 系统公告内容（支持 Markdown，最长 5000 字符）；已弃用，公告内容现通过公告管理接口维护 |
| announcement_display_count | number | 首页公告展示条数（1-20，默认 3） |
| announcement_public_limit | number | 公开公告源 `/api/public/notices` 返回的条数上限（1-100，默认 20） |
| access_guide_notice | string | 接入指南通知内容（支持 Markdown，最长 10000 字符） |
| webhook_secret | string | Webhook 回调密钥（最长 200 字符） |
| cors_enabled | boolean | 是否允许所有来源跨域访问网关 API（开启后 `/api/v1/*` 和 `/api/ollama/*` 返回 `Access-Control-Allow-Origin: *` 并响应 OPTIONS 预检） |
| icp_filing_number | string | ICP 备案号，留空则不展示（最长 200 字符） |
| public_security_filing_number | string | 公安联网备案号，留空则不展示（最长 200 字符） |
| theme_color | string | 主题色（十六进制颜色代码，如 `#00518f`），留空则使用默认靛蓝色 |
| feedback_url | string | 自定义问题反馈链接（最长 2000 字符），必须以 `http(s)://` 开头；留空则不展示，此时若配置了 `repo_name` 则自动生成 CNB 的 Issue 链接；支持 `{repo}` 占位符，将由 `repo_name` 替换；链接以新窗口打开并附带 `noreferrer` |
| repo_name | string | CNB 仓库路径（最长 200 字符），如 `ecustcic/ModelGate`；当 `feedback_url` 为空时，自动生成 `https://cnb.cool/<repo_name>/-/issues/new/choose` |
| ua_restrictions | string | 全站 User-Agent 限制规则 JSON 数组，留空或 `[]` 表示不限制（完整版功能，最长 20000 字符） |
| log_retention_days | number | 请求日志（`logs`）与邮件发送日志（`email_send_log`）的保留天数，0 表示不清理（0-3650）；超过保留期的失败邮件记录会被自动删除，无法再经「重发失败邮件」补发 |
| log_auto_cleanup_enabled | boolean | 是否启用**定时**自动清理，默认 `false`。关闭时保留天数不生效，只能用「立即清理」手动触发。设为 `true` 时合并后的保留天数必须大于 0，否则返回 400 |
| upstream_sync_enabled | boolean | 是否开启上游模型定时同步，默认 `false`。开启后后台定时任务每轮对**启用且开启「参与定时同步」（`auto_sync_models=1`）**的渠道拉取上游 `/models`，**双向同步**：把本地缺失的模型自动创建（`alias` 与 `real_model` 同名），并把上游已不存在的本地模型自动软删除（软删除后若该别名已无其它启用实例，会同步从用户组/用户白名单移除）；新建的非公开模型会写入开启「自动接收新模型」且已启用、未删除的用户组白名单。各渠道可用 `auto_sync_exclude` 排除不想同步的上游模型（**对创建与删除同时生效**，对所有同步入口生效，名单损坏时该渠道本轮跳过；「上游模型」选择器与模型管理不受影响）。单渠道失败只记录服务端日志，不影响其它渠道与后续轮次。没有符合条件的渠道时本轮不执行。定时任务在网关进程内运行，按项目的单实例部署前提设计 |
| upstream_sync_interval_minutes | int | 定时同步间隔（分钟，10-1440，默认 60）。任务每分钟检查一次「距上次运行是否已到间隔」，每轮开始前重读设置，因此开关与间隔保存后下一轮即生效；关闭开关时不执行自动同步。网关进程启动后的首轮不等待间隔；关闭后再开启时按上次运行时间节流。哪些渠道参与由各渠道的 `auto_sync_models` 决定 |
| request_size_limit_enabled | boolean | 是否限制网关推理接口的请求体大小，默认 true。开启时上限 50MB，超限返回 413；关闭后不限制。该键默认不落库，首次保存后才写入 |
| model_status_light_1_hours | int | 模型列表成功率状态灯配置项 1 的统计时长（小时，1-168，默认 1） |
| model_status_light_2_hours | int | 模型列表成功率状态灯配置项 2 的统计时长（小时，1-168，默认 2） |
| model_status_light_3_hours | int | 模型列表成功率状态灯配置项 3 的统计时长（小时，1-168，默认 3） |
| top_users_visible | boolean | 是否允许普通用户在首页查看 Top 用户排行（默认 true）；管理员始终可见 |
| overview_global | boolean | 是否允许普通用户在首页概览查看全局统计（默认 true）；关闭后普通用户只看自己的统计，管理员始终看全局 |
| vision_fallback_enabled | boolean | 是否开启「图片自动路由到识图模型」；开启后，用户向未标记支持识图的模型发送图片时，自动改路由到支持识图的模型 |
| vision_fallback_alias | string | 指定优先使用的识图模型别名（最长 255 字符）；留空时从已启用且标记「支持识图」的模型中自动选择 |
| model_fallback_enabled | boolean | 是否开启「模型自动替补」全局开关；开启后，用户请求的模型不存在或被禁用时，自动路由到其他模型 |
| model_fallback_alias | string | 指定优先使用的替补模型别名（最长 255 字符）；留空时从已启用且当前用户可见的模型中按权重自动挑选 |
| quota_fallback_enabled | boolean | 是否开启「达到限额后自动路由」全局开关；开启后，模型独立配额超限时按权重逐个尝试其他可用模型，用户配额或速率限制超限时只尝试不占用户配额的模型。仅对话类协议生效 |
| quota_fallback_alias | string | 指定优先路由的模型别名（最长 255 字符）；留空时从已启用且当前用户可见的模型中按权重自动挑选。用户配额超限时建议指定独立配额或不计费模型 |
| default_model_is_public | boolean | 新增模型的默认可见性（默认 true）；开启后新创建的模型对所有非管理员用户可见，关闭后新增模型默认仅对授权用户可见（白名单）。仅影响新增模型预设值，编辑已有模型以其自身 `is_public` 为准 |
| model_brand_groups | string | 模型品牌分组规则（JSON 字符串），形如 `[{"label":"深度求索","pattern":"deepseek*"}]`；`pattern` 支持通配符 `*`（匹配任意字符、不区分大小写），按模型 ID 前缀归组，用于模型列表页按品牌筛选展示。未命中任何品牌组的模型归入「其他」 |
| runtime_features | object | 可运行时开关的功能，形如 `{ "redeemCode": true }`。仅包含当前构建版本支持的功能；`redeemCode` 为完整版专属。关闭后对应入口从菜单隐藏、相关接口返回 404，已发放数据保留 |

> 精简版固定保留账号密码登录；返回时会隐藏 OIDC 配置、公告内容、公告展示条数、接入指南通知和 Webhook 密钥，更新时忽略 `oidc_*`、`announcement_content`、`announcement_display_count`、`access_guide_notice` 与 `webhook_secret` 字段。

---

## 管理接口 - 邮件通知

邮件通知用于在创建/修改系统公告时，向「用户列表中填写了邮箱且处于启用状态」的用户发送通知邮件。支持配置多个 SMTP 发件账号，并按优先级与单日发送上限自动分流：优先使用优先级最高的账号，同一优先级内的多个账号轮流分配；当且仅当较高优先级的所有账号均已达到单日上限时，才降级使用下一优先级的账号；全部账号额度用尽时剩余用户当日不再发送。单封邮件若在某个账号发送失败，会自动尝试用下一优先级的可用账号补发；所有账号均失败后才记录为失败，可通过「重发失败邮件」手动补发（重发同样按优先级依次尝试可用账号，且不占用单日额度）。

邮件发送在公告保存之后于后台异步进行，不阻塞公告创建/修改接口；可配置在发送完成后向指定管理员邮箱发送结果汇报邮件。每封邮件的成败都会写入 `email_send_log` 表，失败的邮件不会自动重试，可通过「重发失败邮件」接口手动补发（见下文）。

邮件相关配置（全局开关、标题模板、发件名称、页脚）与发件账号独立维护，不随「系统设置」的统一保存提交。

发件账号的 SMTP 密码在落库时默认以 AES-256-GCM 加密存储（密钥取自 `EMAIL_ENCRYPTION_SECRET`，未配置时回退 `JWT_ACCESS_SECRET`；两者均未配置则写入明文并在日志告警）。接口返回密码时始终以掩码 `••••••••` 呈现，仅管理员可访问。

### GET /api/admin/email/settings

获取邮件通知全局配置。

**认证:** 管理员

**响应 (200):**
```json
{
  "message": "ok",
  "data": {
    "enabled": true,
    "subject_template": "【系统公告】{title}",
    "from_name": "",
    "footer": "",
    "report_enabled": false,
    "report_to": "",
    "blocked_domains": ""
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| enabled | boolean | 是否启用邮件通知（总开关） |
| subject_template | string | 邮件标题模板，支持 `{title}`（公告标题）与 `{date}`（日期）占位符 |
| from_name | string | 默认发件名称，留空则使用发件账号自身的发件名称 |
| footer | string | 邮件正文页脚，附加在公告内容之后；支持内联 HTML（例如超链接 `<a href="https://..." target="_blank" rel="noopener noreferrer">CIC模型网关</a>`），纯文本版会自动转换为「文字 (URL)」 |
| report_enabled | boolean | 是否在公告邮件发送完成后，向指定管理员邮箱发送结果汇报 |
| report_to | string | 接收汇报的管理员邮箱，多个用逗号或换行分隔；`report_enabled` 为 true 时生效 |
| blocked_domains | string | 屏蔽的收件邮箱域名列表，多个用逗号或换行分隔；仅精确匹配完整域名（不含其子域），如配置 `ecust.edu.cn` 会屏蔽 `a@ecust.edu.cn` 但不会屏蔽 `a@mail.ecust.edu.cn` |

### PUT /api/admin/email/settings

更新邮件通知全局配置。

**认证:** 管理员

**请求体:**
```json
{
  "enabled": true,
  "subject_template": "【系统公告】{title}",
  "from_name": "",
  "footer": "",
  "report_enabled": false,
  "report_to": "",
  "blocked_domains": ""
}
```

**响应 (200):** 返回更新后的配置。

### GET /api/admin/email/senders

获取全部发件账号列表（密码以掩码返回）。

**认证:** 管理员

**响应 (200):**
```json
{
  "message": "ok",
  "data": [
    {
      "id": 1,
      "name": "主账号",
      "host": "smtp.example.com",
      "port": 465,
      "secure": true,
      "auth_user": "noreply@example.com",
      "auth_pass": "••••••••",
      "from_address": "noreply@example.com",
      "from_name": "ModelGate 通知",
      "daily_limit": 500,
      "priority": 10,
      "enabled": true,
      "sent_today": 12,
      "sent_date": "2026-07-09"
    }
  ]
}
```

### POST /api/admin/email/senders

新增发件账号。

**认证:** 管理员

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| name | string | 账号名称（1-100 字符） |
| host | string | SMTP 服务器地址 |
| port | number | 端口（1-65535） |
| secure | boolean | 是否使用 SSL/TLS 隐式加密（如 465）；false 表示 STARTTLS（如 587/25） |
| auth_user | string | 认证用户名（可选，可留空表示无需认证） |
| auth_pass | string | 认证密码（可选，可留空） |
| from_address | string | 发件地址 |
| from_name | string | 发件名称（可选） |
| daily_limit | number | 单日发送上限，0 表示不限制（0-100000） |
| priority | number | 优先级，数值越大越优先使用 |
| enabled | boolean | 是否启用该账号 |

**响应 (201):** 返回创建的账号。

### PUT /api/admin/email/senders/{id}

更新指定发件账号。字段同新增；`auth_pass` 传掩码 `••••••••` 或留空表示保留原密码。

**认证:** 管理员

**响应 (200):** 返回更新后的账号；账号不存在返回 404。

### DELETE /api/admin/email/senders/{id}

删除指定发件账号。

**认证:** 管理员

**响应 (200):** `{ "message": "发件账号已删除。" }`；账号不存在返回 404。

### POST /api/admin/email/senders/{id}/test

向指定邮箱发送一封测试邮件，用于验证账号配置。

**认证:** 管理员

**请求体:**
```json
{
  "to": "admin@example.com"
}
```

`to` 可选，留空则发送至该账号的 `from_address`。

**响应 (200):** `{ "message": "测试邮件已发送至 admin@example.com。" }`；发送失败返回 502 并附带错误信息。

### POST /api/admin/email/resend-failed

重发此前发送失败的公告邮件。仅针对 `email_send_log` 中状态为 `failed` 的记录，按公告分组补发，且**不占用发件账号的单日发送额度**。补发时按优先级从高到低依次尝试可用发件账号，任一账号发送成功即标记该记录为 `sent`；全部账号失败仍保持 `failed`，可继续重发。

**认证:** 管理员

**请求体:**
```json
{
  "announcement_id": 12
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| announcement_id | number | 可选；指定只重发该公告的失败邮件，不传则重发全部失败邮件（含广播邮件） |

**响应 (200):**
```json
{
  "message": "已处理失败邮件重发：尝试 3 封，成功 3，失败 0。",
  "data": {
    "attempted": 3,
    "sent": 3,
    "failed": 0,
    "skipped_missing": 0,
    "errors": []
  }
}
```

- `skipped_missing`：对应公告已不存在（被删除）或广播邮件正文缺失而跳过的失败记录数。
- 没有失败邮件时返回 `message: "没有需要重发的失败邮件。"`。

> 失败的邮件不会被自动重试：每次公告或广播邮件发送会在后台异步进行，并将每封的成败写入 `email_send_log`；管理员在完成通知邮件中获知失败数后，可在此手动补发（绕过单日额度），而非等待次日。广播邮件的失败记录同样在此处补发。

### POST /api/admin/email/send

向全部用户或指定用户组主动发送一封邮件通知，不经过系统公告。收件人取有邮箱、已启用且未删除的用户；指定用户组时再叠加 `group_id` 过滤。邮件标题使用「邮件通知」中的标题模板渲染，正文支持 Markdown，分页与页脚沿用邮件通知设置。发送沿用多账号优先级与单日额度策略，失败自动降级到其他可用发件账号。**该接口为后台异步发送**：提交后立即返回，邮件在后台逐个发送，不会阻塞请求；请勿重复提交。

**认证:** 管理员（仅限 web 登录，不接受 API Key）

**请求体:**
```json
{
  "title": "全员通知",
  "content": "这是一封**主动发送**的邮件。",
  "target": "group",
  "group_id": 3
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| title | string | 必填；邮件标题，最长 500 字符，用于标题模板的 `{title}` 占位符 |
| content | string | 必填；邮件正文，支持 Markdown，最长 20000 字符 |
| target | string | 必填；`all` 表示全部用户，`group` 表示指定用户组 |
| group_id | number | `target` 为 `group` 时必填，且必须为存在的用户组；`target` 为 `all` 时忽略 |

**响应 (200):**
```json
{
  "message": "广播邮件已提交，将在后台发送，请勿重复提交。"
}
```

- 接口仅做参数与用户组存在性校验后提交后台任务，立即返回，不返回发送结果。
- 实际发送进度与成败由后台任务处理并记录到 `email_send_log`；邮件功能未启用或未配置发件账号时任务会在后台跳过。
- 发送完成后若「邮件通知」中开启了「发送完成后通知管理员」，会向管理员邮箱发送一封完成汇报（沿用该配置），汇报包含计划数、成功、失败与额度跳过数量，与公告邮件一致。
- 广播邮件的失败记录同样写入 `email_send_log`（`kind = broadcast`，并保存邮件标题与正文），可在「邮件通知」设置的「重发失败邮件」中手动补发。
- 同一时间仅允许一个广播发送任务；若已有任务进行中，接口返回 `409` 并提示「已有广播邮件发送任务进行中，请稍后再试。」

### GET /api/admin/email/failed-logs

查看邮件发送日志。默认返回全部记录，可通过 `status` 参数只查失败或成功的记录，用于排查发送失败的原因。

**认证:** 管理员

**查询参数:**

| 参数 | 类型 | 说明 |
|:---|:---|:---|
| status | string | 可选；`failed` 仅返回失败记录，`sent` 仅返回成功记录，不传则返回全部 |

**响应 (200):**
```json
{
  "data": [
    {
      "id": 5,
      "announcement_id": 12,
      "announcement_title": "系统维护通知",
      "kind": "announcement",
      "title": null,
      "recipient_email": "user@example.com",
      "sender_id": 1,
      "status": "failed",
      "error": "连接失败: 认证被拒绝",
      "created_at": "2026-07-09 17:30:00"
    },
    {
      "id": 6,
      "announcement_id": 0,
      "announcement_title": null,
      "kind": "broadcast",
      "title": "全员通知",
      "recipient_email": "a@b.com",
      "sender_id": 1,
      "status": "failed",
      "error": "连接失败: 认证被拒绝",
      "created_at": "2026-07-09 18:00:00"
    }
  ]
}
```

- `kind` 为 `announcement`（系统公告）或 `broadcast`（广播邮件）。
- `kind = broadcast` 时 `announcement_id` 为 `0`、`announcement_title` 为 `null`，邮件标题与正文取自 `title` 字段。
- 关联公告已删除时 `announcement_title` 为 `null`。
- 记录按 `created_at` 倒序返回。

---

## 站点信息

### GET /api/site-info

获取首页展示所需的公开站点信息（备案号、侧边栏问题反馈链接等），无需认证。

**响应 (200):**
```json
{
  "data": {
    "icp_filing_number": "苏ICP备2023000758号-3",
    "public_security_filing_number": "沪公网安备31012102000146号",
    "feedback_url": "https://cnb.cool/ecustcic/ModelGate/-/issues/new/choose",
    "runtime_features": { "redeemCode": true }
  }
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| icp_filing_number | string | ICP 备案号，未配置时为空字符串 |
| public_security_filing_number | string | 公安联网备案号，未配置时为空字符串 |
| feedback_url | string | 问题反馈链接，未配置时为空字符串 |
| runtime_features | object | 面向客户端的运行时功能开关子集（构建版本与管理员设置合并后的结果），供前端决定菜单入口是否展示 |

---

## 公开公告源

### GET /api/public/notices

面向外部站点同步系统公告的公开只读接口，**无需任何认证**。

- 只返回管理员在公告管理中勾选「同步到公开公告源」的公告（`public_visible = 1`），未勾选的公告不对外可见。该勾选只控制是否进入**对外**公开源，不影响站内公告列表与首页展示的可见性。
- 返回全量快照，按 `created_at` 倒序，条数上限由设置项 `announcement_public_limit` 控制（默认 20）。不提供增量参数，对端应整包替换。
- 响应头固定附带 `Access-Control-Allow-Origin: *`，不受 `cors_enabled` 设置影响；`GET` 无自定义请求头即可跨域读取，属于简单请求，不触发预检。若脚本手工设置 `If-None-Match` 会触发预检，`OPTIONS` 已放行该请求头。
- 响应头 `Cache-Control: public, max-age=300`，浏览器与 CDN 可直接缓存。
- 支持 `ETag` / `If-None-Match`，内容未变时返回 `304` 且无响应体。
- `url` 指向本网关的公告详情页 `${public_base_url}/notice/{id}`，该页面只对 `public_visible = 1` 的公告开放，其余返回 404。`public_base_url` **未配置时接口直接返回 503**，不输出指向占位域名或反代内网地址的死链。
- 精简版返回 `404`（公告为完整版功能）。
- 依赖 `announcements.public_visible` 列，由启动时的数据库初始化自动补齐（`ensureColumn`，默认 `0`），升级后无需手工迁移。

**响应 (200):**
```json
{
  "items": [
    {
      "id": "12",
      "title": "AI 站开放内测",
      "date": "2026-11-20",
      "url": "https://your-domain.com/notice/12",
      "summary": "可选的摘要"
    }
  ],
  "updatedAt": "2026-11-20T10:00:00.000Z"
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| items | array | 公告列表，按发布时间倒序；无公开公告时为空数组 |
| items[].id | string | 公告 ID 的字符串形式，稳定唯一，可用于合并去重 |
| items[].title | string | 公告标题 |
| items[].date | string | 公告发布日，格式 `YYYY-MM-DD`（UTC） |
| items[].url | string | 公告详情页绝对地址 |
| items[].summary | string | 正文折叠空白后截取的纯文本摘要；截断按码点进行（不会切断 emoji），总长不超过 120 个码点，超长以 `…` 结尾。摘要不做 Markdown 解析，可能残留 `#`、`**` 等标记 |
| updatedAt | string | 已公开公告中最新的发布时间（ISO 8601 UTC）；无公开公告时为 `1970-01-01T00:00:00.000Z`。取消公开最新一条公告时该值会回退，**不要**用它做增量水位线，本接口是全量快照 |

**响应 (304):** 无响应体，仅当请求带 `If-None-Match` 且与当前 `ETag` 匹配时返回。

**响应 (503):** `public_base_url` 未配置（带 `Retry-After: 3600`）或数据库繁忙（带 `Retry-After: 2`）。

---

## Webhook 回调

### POST /api/webhook

接收外部平台的用户变更事件推送，HMAC-SHA256 验签后自动根据用户角色/标签匹配用户组。

**签名验证:**

> 精简版不包含 Webhook 回调功能，本接口返回 404。

签名从请求体 `signature` 字段读取，计算方式：

```
HMAC-SHA256(webhook_secret, id + "." + type + "." + timestamp + JSON(data))
```

其中 `JSON(data)` 为 `data` 字段的紧凑 JSON 序列化。`timestamp` 允许 5 分钟偏差（防重放）。

若载荷携带非空 `app_id`，验签会先按上述不含 `app_id` 的字符串计算，失败后再按含 `app_id` 的变体计算：

```
HMAC-SHA256(webhook_secret, id + "." + type + "." + timestamp + "." + app_id + JSON(data))
```

`app_id` 非空且与当前 OIDC 客户端 ID（`oidc_client_id`）不一致时，事件被忽略并返回「app_id 与当前 OIDC 客户端不匹配，已忽略」；`app_id` 为空时不做该校验。

**幂等去重:** 验签通过后按事件 ID 去重。同一 `id` 在 15 分钟窗口内重复投递直接返回 200 与「重复的事件已处理，已忽略。」，不再重复应用状态变更。该去重为进程内存实现，多实例部署下仅保证单实例内幂等；处理失败时会释放去重标记，发送方以同一 `id` 重试仍可生效。

**请求体:**
```json
{
  "id": "361e4176-1ee8-4c34-a209-b90f7110b1be",
  "type": "user.role_change",
  "timestamp": "2026-05-11T06:54:03Z",
  "app_id": "optional_app_id",
  "signature": "sha256=<HMAC-SHA256 hex>",
  "data": {
    "user_id": "311039016986218496",
    "old_role": "user",
    "new_role": "certified"
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| id | string | 事件唯一 ID（UUID v4），用于幂等去重 |
| type | string | 事件类型 |
| timestamp | string | 事件发生时间（ISO 8601） |
| signature | string | `sha256=<hex>` 格式的 HMAC-SHA256 签名 |
| app_id | string | 可选，来源应用标识 |
| data | object | 业务载荷，随事件类型不同 |

**支持的事件类型:**

| type | 说明 | data 字段 |
|:---|:---|:---|
| user.role_change | 用户角色变更 | user_id, old_role, new_role |
| user.tags_changed | 用户标签变更 | user_id, action(set/add/remove), tags[] |
| user.identity_change | 身份信息变更（仅记录） | user_id, field |
| user.status_change | 用户状态变更（禁用/启用） | user_id, new_status(`blocked`/`active`) |

**`user.status_change` 说明:**

- `new_status=blocked` 将用户 `enabled` 置 0（禁用），`active` 置 1（启用）；其它取值返回提示且**不写库**。
- 状态已一致时直接返回「无需变更」，不重复写库；重复投递由事件 `id` 去重。
- 该事件**可以定位到已禁用用户**：网关按 `oidc_subject` 查找用户时不校验 `enabled`，否则用户一旦被禁用就再也收不到解封事件，将永久锁死。软删除（`deleted_at` 非空）的用户仍然找不到，返回「用户不存在，已忽略」。

**分组匹配逻辑:**

系统在用户表维护 `webhook_role` 和 `webhook_tags` 快照，每次事件更新快照后用完整的 `{ role, tags }` 作为 claims 调用各用户组的 Claim 表达式进行匹配。无匹配时回退到默认组。

用户按 `oidc_subject` 定位，**不校验 `enabled`**：禁用用户仍能被后续事件定位并同步状态（解封的前提），仅软删除的用户会被忽略。

- `role_change`: 更新 role 快照，合并已有 tags，重新匹配。**用户已禁用时跳过**（不改写分组，等解封后同步）
- `tags_changed`: 按 action 更新 tags 快照（`set` 全量替换 / `add` 合并去重 / `remove` 删除），合并已有 role，重新匹配。**用户已禁用时同样跳过**
- `status_change`: 只切换 `enabled`，不动角色/标签快照，也不重新匹配分组。**这是禁用用户唯一的出口**，故不受上述跳过规则限制

Claim 表达式示例：`role == "certified"`、`tags contains "先锋会员"`、`role == "certified" AND tags contains "VIP"`

**响应 (200):**
```json
{
  "message": "已将用户分组更新为 3",
  "event_id": "361e4176-1ee8-4c34-a209-b90f7110b1be"
}
```

重复事件同样返回 200：

```json
{
  "message": "重复的事件已处理，已忽略。",
  "event_id": "361e4176-1ee8-4c34-a209-b90f7110b1be"
}
```

`app_id` 与当前 OIDC 客户端 ID 不一致时返回 200，`message` 为「app_id 与当前 OIDC 客户端不匹配，已忽略」。

**错误响应:**

| 状态码 | 说明 |
|:---|:---|
| 400 | 请求体格式错误或缺少必要字段 |
| 403 | 签名验证失败或时间戳过期 |
| 413 | 请求体超过 4MB |
| 500 | 事件处理失败（此时会释放去重标记，可用同一 `id` 重试） |
| 503 | Webhook 密钥未配置 |

---

## 管理接口 - 用户管理

### GET /api/admin/users

分页查询用户列表，支持搜索和排序。

**认证:** 管理员

**查询参数:**

| 参数 | 类型 | 默认值 | 说明 |
|:---|:---|:---|:---|
| limit | 1-100 | 20 | 每页数量 |
| offset | int | 0 | 偏移量 |
| keyword | string | | 按用户名搜索 |
| group_id | int / "all" | | 按用户组筛选 |
| role | string | | 按角色筛选：`admin` / `user` |
| sort_by | string | created_at | 排序字段：`created_at` / `used_requests` / `used_tokens` / `username` |
| sort_dir | string | desc | 排序方向：`asc` / `desc` |

**响应 (200):**
```json
{
  "data": [
    {
      "id": 1,
      "username": "admin",
      "email": "admin@example.com",
      "role": "admin",
      "group_id": 1,
      "group_name": "default",
      "rpm": -1, "qps": -1, "tpm": -1,
      "quota_tokens": null, "quota_requests": null,
      "period_cycles": null,
      "used_tokens": 1234, "used_requests": 56,
      "allowed_model_aliases": [],
      "note": null,
      "enabled": 1,
      "created_at": "2026-05-08 00:00:00",
      "group_rpm": -1, "group_qps": -1, "group_tpm": -1,
      "group_quota_requests": null, "group_quota_tokens": null,
      "group_period_cycles": null,
      "effective_rpm": -1, "effective_qps": -1, "effective_tpm": -1,
      "effective_quota_requests": null, "effective_quota_tokens": null,
      "periods": []
    }
  ],
  "paging": { "limit": 20, "offset": 0, "total": 1 },
  "sorting": { "sort_by": "created_at", "sort_dir": "desc" }
}
```

> 旧单档标量列（`quota_period`、`period_quota_tokens`、`period_quota_requests`、`period_used_tokens`、`period_used_requests`、`period_reset_at`）已停止写入，也不再被查询，因此不会出现在本响应中；它们仅保留在库中供回滚参考。用户的周期配置与用量以 `period_cycles` 与 `periods` 为准，组的档位定义见 `group_period_cycles`。

### POST /api/admin/users

创建用户。

**认证:** 管理员

**请求体:**
```json
{
  "username": "newuser",
  "password": "12345678",
  "email": "user@example.com",
  "role": "user",
  "group_id": 1,
  "enabled": true,
  "group_locked": false,
  "rpm": -1, "qps": -1, "tpm": -1,
  "quota_tokens": null,
  "quota_requests": null,
  "period_cycles": [
    { "seconds": 86400, "quota_tokens": 500000, "quota_requests": 1000 }
  ],
  "allowed_model_aliases": [],
  "note": "备注"
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| username | string | 是 | | 仅英文字母和数字，3-32 位 |
| password | string | 是 | | 8-72 字节（UTF-8，一个汉字约 3 字节） |
| email | string | 否 | null | 邮箱，用于 OIDC 账号关联 |
| role | string | 否 | user | `admin` / `user` |
| group_id | int/null | 否 | 默认组 | 用户组 ID |
| enabled | bool | 否 | true | 是否启用 |
| group_locked | bool | 否 | false | 锁定身份组；开启后 OIDC 登录与过期回收定时任务都不再修改该用户的身份组，由管理员手动指定 |
| rpm / qps / tpm | int | 否 | -1 | 速率限制，-1 表示继承组设置 |
| quota_tokens / quota_requests | int/null | 否 | null | 总量配额，`null` 表示继承组设置，`-1` 表示不限制（覆盖组） |
| period_cycles | object[]/null | 否 | [] | 多档重置周期，见「多档重置周期」一节（仅完整版）；档位内额度留空表示继承组档，`-1` 表示不限制并覆盖组档 |
| allowed_model_aliases | string[] | 否 | [] | 非公开模型白名单，为空表示不额外授权（公开模型不受白名单限制）。保存时按「别名是否存在于 models 表且未删除」校验，禁用模型的别名会保留（禁用只影响路由，不影响授权） |
| note | string | 否 | null | 备注，最长 500 字符 |

**响应 (201):**
```json
{
  "message": "用户创建成功。",
  "data": { "id": 1, "username": "newuser", "period_cycles": null, "periods": [], ... },
  "warnings": ["以下模型别名不存在，已忽略: xxx"]
}
```

> `data` 与 `GET /api/admin/users` 列表项同构：`period_cycles` 为该用户自有的档位定义与运行时状态，`periods` 为生效档位（自有档 + 继承自用户组的档位）的当前状态——继承档的用量取该用户自己的计数（`users.group_period_cycles`，按每用户独立计数），因此 `periods` 里的 `used_*` 就是真实用量。`group_period_cycles` 则是所属组的档位**定义**，仅用于前端提示「继承自用户组」，不含该用户的用量。

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| message | string | 操作结果描述 |
| data | object | 创建后的用户数据 |
| warnings | string[] | 被忽略的模型别名提示（仅当有不存在于 models 表的别名时出现） |

### PUT /api/admin/users/:id

更新用户，所有字段可选。

**认证:** 管理员

**请求体:**
```json
{
  "role": "admin",
  "enabled": true,
  "group_locked": false,
  "rpm": 100,
  "new_password": "新密码",
  "reset_usage": "all"
}
```

| reset_usage 值 | 效果 |
|:---|:---|
| `"all"` | 重置总量 + 周期用量（含所有周期档的用量与重置锚点） |
| `"total"` | 仅重置总量用量 |
| `"period"` | 仅重置周期用量（含所有周期档的用量与重置锚点） |

`group_locked` 含义见 POST 创建接口字段表；开启后该用户的身份组不受 OIDC 同步与过期回收影响。

> `new_password` 为 8-72 字节（UTF-8 编码，一个汉字约 3 字节）；提交后该用户的全部令牌立即失效。

> 精简版忽略 `period_cycles`；`reset_usage: "period"` 返回 404，`reset_usage: "all"` 仅重置总量用量。

**响应 (200):**
```json
{
  "message": "用户更新成功。",
  "data": { "id": 1, "username": "newuser", "period_cycles": null, "periods": [], ... },
  "warnings": ["以下模型别名不存在，已忽略: xxx"]
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| message | string | 操作结果描述 |
| data | object | 更新后的用户数据 |
| warnings | string[] | 被忽略的模型别名提示（仅当有不存在于 models 表的别名时出现） |

> `data` 与 `GET /api/admin/users` 列表项同构：`period_cycles` 为该用户自有的档位定义与运行时状态，`periods` 为生效档位（自有档 + 继承自用户组的档位）的当前状态——继承档的用量取该用户自己的计数（`users.group_period_cycles`，按每用户独立计数），因此 `periods` 里的 `used_*` 就是真实用量。`group_period_cycles` 则是所属组的档位**定义**，仅用于前端提示「继承自用户组」，不含该用户的用量。

### DELETE /api/admin/users/:id

软删除用户。不能删除最后一个启用的管理员。

**认证:** 管理员

**响应 (200):**
```json
{ "ok": true, "message": "用户删除成功。" }
```

---

## 管理接口 - 配额概览

### GET /api/admin/quota-overview

获取系统全局配额概览，包括用户统计、各用户组配额配置、各渠道配额与使用量、特殊配额模型使用情况。

**认证:** 管理员

**响应 (200):**
```json
{
  "total_users": 5,
  "total_keys": 8,
  "groups": [
    {
      "id": 1,
      "name": "default",
      "user_count": 3,
      "rpm": -1,
      "qps": -1,
      "tpm": -1,
      "quota_tokens": null,
      "quota_requests": 100,
      "periods": []
    }
  ],
  "channels": [
    {
      "id": 1,
      "name": "OpenAI",
      "quota_mode": "dual",
      "model_count": 2,
      "quota_tokens": 1000000,
      "quota_requests": null,
      "used_tokens": 250000,
      "used_requests": null,
      "remaining_tokens": 750000,
      "remaining_requests": null,
      "periods": [
        {
          "id": "p1",
          "period_seconds": 86400,
          "period_label": "每日",
          "quota_tokens": 500000,
          "quota_requests": null,
          "used_tokens": 120000,
          "used_requests": 0,
          "remaining_tokens": 380000,
          "remaining_requests": null,
          "reset_at": "2026-06-02T00:00:00.000Z"
        }
      ]
    }
  ],
  "models": [
    {
      "id": 1,
      "alias": "gpt-4",
      "real_model": "gpt-4-turbo",
      "channel_name": "OpenAI",
      "quota_mode": "independent",
      "quota_requests": 1000,
      "quota_tokens": 500000,
      "used_requests": 150,
      "used_tokens": 75000,
      "remaining_requests": 850,
      "remaining_tokens": 425000,
      "periods": [
        {
          "id": "c1",
          "period_seconds": 3600,
          "period_label": "每小时",
          "quota_tokens": 50000,
          "quota_requests": 100,
          "used_tokens": 12000,
          "used_requests": 30,
          "remaining_tokens": 38000,
          "remaining_requests": 70,
          "reset_at": "2026-06-01T00:00:00.000Z"
        }
      ]
    }
  ]
}
```

> 精简版不支持多档重置周期：`periods` 恒为 `[]`，`period_cycles` 提交会被忽略；`used_*` / `remaining_*` 等总配额字段不受影响。
>
> `groups` / `channels` / `models` 各项均带 `periods` 数组（多档重置周期的当前状态，见「多档重置周期」一节）；用户组自身不持有运行时计数，其 `periods` 只反映定义值，`used_*` 恒为 0。
>
> 用户组配额为每用户独立生效的限制，非总量池。`bypass_group` 模型的 `used_*`、`remaining_*` 为 `null`，其 `periods` 为 `[]`。
>
> `channels` 各项的 `quota_mode` 为渠道配额模式（见「速率限制与配额」）。渠道自身配额仅在 `independent` / `dual` 下生效：其余模式下 `used_*`、`remaining_*` 为 `null`，`periods` 为 `[]`，`quota_tokens` / `quota_requests` 仍回显配置值。

---

## 管理接口 - 用户组

### GET /api/admin/groups

获取用户组列表。

**认证:** 管理员

**查询参数:** `limit`（1-100，默认 50），`offset`（默认 0）

**响应 (200):**
```json
{
  "data": [
    {
      "id": 1,
      "name": "default",
      "description": null,
      "rpm": -1, "qps": -1, "tpm": -1,
      "quota_requests": null, "quota_tokens": null,
      "period_cycles": null,
      "allowed_model_aliases": [],
      "allowed_channel_ids": [],
      "auto_whitelist_models": 0,
      "oidc_claim_expr": null,
      "oidc_claim_priority": 0,
      "is_default": 1,
      "enabled": 1,
      "user_count": 10
    }
  ],
  "paging": { "limit": 50, "offset": 0, "total": 1 }
}
```

### POST /api/admin/groups

创建用户组。

**认证:** 管理员

**请求体:**
```json
{
  "name": "vip",
  "description": "VIP 用户",
  "rpm": 200, "qps": 50, "tpm": 1000000,
  "quota_requests": 10000,
  "quota_tokens": 50000000,
  "period_cycles": [
    { "seconds": 86400, "quota_tokens": 5000000, "quota_requests": 1000 }
  ],
  "allowed_model_aliases": ["gpt-4", "claude-3"],
  "allowed_channel_ids": [1, 2],
  "auto_whitelist_models": false,
  "oidc_claim_expr": "role == \"vip\"",
  "oidc_claim_priority": 100,
  "is_default": false
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| name | string | 是 | | 组名，1-64 字符 |
| description | string | 否 | null | 描述，最长 200 字符 |
| rpm / qps / tpm | int | 否 | -1 | 速率限制，-1 表示不限 |
| quota_requests / quota_tokens | int/null | 否 | null | 总量配额，null 表示不限 |
| period_cycles | object[] | 否 | [] | 多档重置周期，见「多档重置周期」一节；组档按每用户独立计数生效，用户档可按周期继承或覆盖（仅完整版） |
| allowed_model_aliases | string[] | 否 | [] | 非公开模型白名单，为空表示不额外授权（公开模型不受白名单限制）。保存时按「别名是否存在于 models 表且未删除」校验，禁用模型的别名会保留（禁用只影响路由，不影响授权） |
| allowed_channel_ids | int[] | 否 | [] | 可命中渠道白名单（按渠道 id），为空表示允许所有渠道；不在白名单内的渠道在路由和模型列表中会被过滤 |
| auto_whitelist_models | bool | 否 | false | 自动接收新模型：开启后（且组处于启用状态），同步上游模型、批量添加或单条新建的**非公开**模型会自动追加到本组模型白名单（仅并集追加，不覆盖已有别名；公开模型不受白名单限制故不写入） |
| oidc_claim_expr | string | 否 | null | OIDC Claim 匹配表达式，最长 512 字符 |
| oidc_claim_priority | int | 否 | 0 | 匹配优先级，0-9999，越大越优先 |
| is_default | bool | 否 | false | 设为默认组（新用户自动加入） |

**响应 (201):**
```json
{
  "message": "用户组创建成功。",
  "data": { "id": 1, "name": "vip", ... },
  "warnings": ["以下模型别名不存在，已忽略: xxx"]
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| message | string | 操作结果描述 |
| data | object | 创建后的用户组数据 |
| warnings | string[] | 被忽略的模型别名提示（仅当有不存在于 models 表的别名时出现） |

#### OIDC Claim 表达式语法

用于 OIDC 登录时自动分配用户组：

```
# 操作符：==、!=、contains、matches（正则）、exists
# 逻辑：AND、OR、括号分组
# 点号访问嵌套字段

role == "admin"
groups contains "vip"
org.department == "engineering"
tdp_social.tencent_uin exists
(role == "staff" OR role == "admin") AND org.type == "enterprise"
email matches ".*@company\\.com"
```

`oidc_claim_priority` 越高越优先匹配，用于解决多个组表达式同时满足时的冲突。

OIDC 身份组在每次登录或绑定账号时都会**重新评估**：若 Claim 当前匹配某个组，则加入该组并刷新同步时间；若 Claim 不再匹配任何组，且用户当前所在的组本身是通过 OIDC Claim 表达式映射的组，则自动过期并回退到默认组（无默认组时置空）。管理员手动分配的、未配置 `oidc_claim_expr` 的组不会被自动覆盖或回退。此外，用户可单独开启「锁定身份组」（`group_locked=1`）：开启后该用户的身份组完全由管理员指定，OIDC 登录同步与过期回收定时任务都会跳过它，即使其 Claim 命中某个映射组或当前位于映射组也不会被修改。

匹配到的身份组附带同步时间，受 `oidc_group_expire_days` 控制的有效期约束。网关后台定时任务会扫描超过有效期且期间未重新登录确认的用户，将这类 OIDC 映射组自动回退到默认组，因此即使该用户长期不登录，身份组也会按有效期自动过期，不会永久保留。

对于功能上线前已匹配到 OIDC 映射组、但 `oidc_group_synced_at` 为空的历史用户，网关初始化时会一次性回填为当前时间，使其从上线起享有完整的有效期宽限，之后交由后台定时任务按正常 TTL 接管，避免存量数据永久保留。

> 精简版忽略周期配额字段（含 `period_cycles`）和 `oidc_claim_expr` / `oidc_claim_priority`；更新用户组时会保留数据库中已有的 OIDC Claim 映射值。

### PUT /api/admin/groups/:id

更新用户组，所有字段可选。

**认证:** 管理员

请求体字段与 `POST /api/admin/groups` 一致（均为可选），其中 `auto_whitelist_models` 可单独切换该组的「自动接收新模型」开关。

**响应 (200):**
```json
{
  "message": "用户组更新成功。",
  "data": { "id": 1, "name": "vip", ... },
  "warnings": ["以下模型别名不存在，已忽略: xxx"]
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| message | string | 操作结果描述 |
| data | object | 更新后的用户组数据 |
| warnings | string[] | 被忽略的模型别名提示（仅当有不存在于 models 表的别名时出现） |

### DELETE /api/admin/groups/:id

删除用户组。不能删除默认组或仍有用户的组。

**认证:** 管理员

**响应 (200):**
```json
{ "ok": true, "message": "用户组删除成功。" }
```

---

## 管理接口 - 渠道管理

### GET /api/admin/channels

获取所有上游渠道及其模型列表。

**认证:** 管理员

> 渠道 `api_key` 默认对所有管理员可见。当渠道开启 `api_key_private`（仅添加人可见）后，`api_key` 仅对添加人（`created_by` 对应的管理员）可见：非添加人调用时 `api_key` 返回 `null` 且 `can_view_api_key: false`，添加人调用时返回脱敏值且 `can_view_api_key: true`。无添加人渠道（定义见「更新渠道」一节）任意管理员均可查看与修改。响应还包含 `can_manage_api_key_privacy`，表示当前管理员是否有权切换该渠道的「仅添加人可见」开关（无添加人渠道任意管理员可切换，有添加人渠道仅添加人可切换）。列表、创建响应与更新响应使用与写入判定完全相同的口径。

> `api_key` 一律以脱敏形式返回（`****` 加末四位；密钥长度不超过 8 位时全部为 `****`；未配置时为空字符串），不再返回明文。需要明文时由添加人调用下方「获取渠道 API Key 明文」接口按需单次取回。

> 每个渠道额外返回 `multiplier_schedule_list`，为 `multiplier_schedules` 解析后的对象数组（字段同「分时倍率」一节，非法档位已被过滤）。管理端的模型列表要展示「此刻生效倍率」，必须知道所属渠道那一层配了什么，解析结果随列表下发可免得前端各写一遍。

> 支持 `?include_models=0` 只返回渠道级字段，此时每个渠道的 `models` 为空数组，用于只需要渠道状态的后台页面（如系统设置里的定时同步范围展示）。

**响应 (200):**
```json
{
  "data": [
    {
      "id": 1,
      "name": "openai-main",
      "base_url": "https://api.openai.com/v1",
      "api_key": "****abcd",
      "supported_protocols": "[\"chat_completions\"]",
      "multiplier_schedule_list": [
        { "days": [1, 2, 3, 4, 5], "start": "00:00", "end": "08:00", "token_multiplier": 0.5, "request_multiplier": null }
      ],
      "user_agent": "OpenAI/JS 6.39.0",
      "enabled": 1,
      "auto_sync_models": 0,
      "auto_sync_exclude": null,
      "weight": 1,
      "max_concurrency": 64,
      "timeout": 60,
      "quota_mode": "dual",
      "created_by_username": "admin",
      "models": [
        {
          "id": 1,
          "alias": "gpt-4",
          "real_model": "gpt-4-turbo",
          "channel_id": 1,
          "upstream_protocol": "chat_completions",
          "supported_protocols": "[\"chat_completions\"]",
          "is_public": 1,
          "enabled": 1,
          "weight": 1,
          "token_multiplier": 1,
          "request_multiplier": 1,
          "max_concurrency": 0,
          "quota_mode": "follow_group"
        }
      ]
    }
  ]
}
```

### POST /api/admin/channels

创建渠道，可附带初始模型列表。

**认证:** 管理员

> 渠道创建后自动记录当前管理员为添加人（`created_by`），列表接口返回 `created_by_username`。

**请求体:**
```json
{
  "name": "openai-main",
  "base_url": "https://api.openai.com/v1",
  "api_key": "sk-xxx",
  "supported_protocols": ["chat_completions"],
  "user_agent": "OpenAI/JS 6.39.0",
  "weight": 1,
  "max_concurrency": 64,
  "timeout": 60,
  "quota_mode": "dual",
  "quota_tokens": 1000000,
  "quota_requests": null,
  "period_cycles": [
    { "seconds": 86400, "quota_tokens": 500000, "quota_requests": null }
  ],
  "force_include_usage": true,
  "auto_sync_models": false,
  "auto_sync_exclude": ["text-embedding-*"],
  "multiplier_schedules": [
    { "days": [1, 2, 3, 4, 5], "start": "00:00", "end": "08:00", "token_multiplier": 0.5, "request_multiplier": null }
  ],
  "models": [
    {
      "alias": "gpt-4",
      "real_model": "gpt-4-turbo",
      "upstream_protocol": "chat_completions",
      "supported_protocols": ["chat_completions"],
      "copilot_compatibility": false,
      "is_public": true,
      "enabled": true,
      "weight": 1,
      "token_multiplier": 1,
      "request_multiplier": 1,
      "max_concurrency": 0,
      "quota_mode": "follow_group"
    }
  ]
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| name | string | 是 | | 渠道名称 |
| base_url | string | 是 | | 上游 API 地址 |
| api_key | string | 否 | | 上游 API Key |
| api_key_private | boolean | 否 | false | 是否「仅添加人可见」，开启后 `api_key` 仅添加人可见与修改 |
| supported_protocols | string[] | 否 | ["chat_completions"] | 支持的协议：`chat_completions` / `anthropic_messages` / `responses` / `embeddings` / `images` / `other`。各协议对应的网关端点：`chat_completions` → `/api/v1/chat/completions`，`anthropic_messages` → `/api/v1/messages`，`responses` → `/api/v1/responses`，`embeddings` → `/api/v1/embeddings`，`images` → `/api/v1/images/generations` + `/api/v1/images/edits`；`other` 为通用转发（兜底）标识，详见「通用转发 /api/v1/*（兜底）」 |
| user_agent | string | 否 | "" | 渠道级上游 User-Agent，留空时透传客户端 UA 或使用协议默认值 |
| proxy_url | string | 否 | "" | 渠道级上游 HTTP(S) 代理地址，留空表示直连；支持 `http://` / `https://`，可在 URL 中携带代理认证信息 |
| ua_restrictions | string | 否 | "" | 渠道级 User-Agent 限制规则 JSON 数组，留空表示不限制（完整版功能，最长 20000 字符） |
| custom_headers | object\|null | 否 | null | 渠道级自定义 Header，键值对对象；会附加到该渠道的**所有**上游请求（真实转发、模型测试、模型列表探测、`/api/v1/images/edits` 图片编辑）。最多 20 对，名称最长 128 字符且须为 HTTP token 字符，值最长 2048 字符，名称与值的首尾空白会被修剪，值中不允许换行、控制字符或 Unicode 行分隔符（`U+2028`/`U+2029`）等会让 HTTP 头非法的字符（制表符与中文等可打印字符允许）。`Authorization`、`X-Api-Key`、`Api-Key`、`Host`、`Content-Length`、`Transfer-Encoding`、`Connection`、`Upgrade`、`Proxy-Authorization`、`Proxy-Authenticate`、`Via`、`TE`、`Trailer`、`Cookie`、`Content-Type`、`User-Agent`、`Anthropic-Version`、`Anthropic-Beta`、`Accept-Encoding` 不允许配置（大小写不敏感）。标准转发路径下网关托管字段（`Content-Type`、`User-Agent`、鉴权头等）始终覆盖同名自定义值，客户端透传的 `X-Opencode-Session` 则会被本字段的同名值覆盖；`other` 透传路径下自定义 Header 会覆盖客户端的同名透传值，但 `Authorization` / `X-Api-Key` 仍由网关最后设置。库中已存数据读取时逐键过滤：混入黑名单键或非法值时只丢弃该项，其余仍生效 |
| group_name | string\|null | 否 | null | 渠道分组名，最长 64 字符，保存时去掉首尾空白；留空或 `null` 表示未分组。**仅用于前端列表组织，不参与请求路由**（既不影响模型选路，也不影响配额与并发统计口径） |
| retry_status_codes | int[]\|null | 否 | null | 渠道级触发换渠道的状态码列表，元素取值 400-599，最多 64 个，保存时去重升序。上游返回这些状态码时改用同别名的其他候选渠道并计入熔断；`5xx` 无条件生效，不受此列表影响。留空或 `null` 表示沿用系统设置里的全局默认（内置默认 `401`/`402`/`403`/`429`）。单个模型可用模型级 `retry_status_codes` 覆盖。判定只看状态码，不解析响应报文内容 |
| expires_at | string\|null | 否 | null | 过期时间（本地 datetime，如 `2026-08-01T00:00`），null 或留空表示永不过期；到达该时间后渠道在路由中自动不可用，管理员对任意渠道执行操作后，已过期渠道会被彻底禁用并级联禁用其模型 |
| time_restrictions | string | 否 | "" | 限制时段 JSON 数组（最多 20 个），每个元素含 `days`（1-7，周一至周日）、`start`、`end`（HH:MM，**按 UTC 解释**）；配置后渠道仅在该时段内可用，留空表示不限制；`start` 不可等于 `end`，`end` 早于 `start` 表示跨午夜，此时凌晨段归属**前一日**的 `days`（`22:00-06:00` 勾周一 = 周一 22:00 至周二 06:00），与分时倍率同一份判定。管理端编辑器可选时区（默认设置者浏览器时区）按墙上时间填写，保存时自动换算为 UTC 并同步平移星期；换算不可行（如落在该时区夏令时跳过的空档里）时编辑器会标红并阻止保存，不会把墙上时间当 UTC 落库。换算与分时倍率共用 `lib/shared/time-window.ts` |
| weight | int | 否 | 1 | 路由权重 |
| max_concurrency | int | 否 | 64 | 最大并发数 |
| timeout | int | 否 | 60 | 超时时间（秒） |
| quota_mode | enum | 否 | "dual" | 渠道配额模式：`follow_group`（跟随用户组：仅受用户组配额和速率限制，渠道自身配额不生效）/ `bypass_group`（绕过用户组：用户组配额、速率限制与渠道自身配额均不生效）/ `independent`（独立配额：跳过用户组限制，使用渠道自身配额）/ `dual`（双重限制：同时受用户组配额与速率限制和渠道自身配额约束）。默认 `dual` 与历史行为一致 |
| quota_tokens | int\|null | 否 | null | 渠道总 Token 配额，null 表示不限制；仅 `quota_mode` 为 `independent` / `dual` 时参与判定 |
| quota_requests | int\|null | 否 | null | 渠道总请求配额，null 表示不限制；仅 `quota_mode` 为 `independent` / `dual` 时参与判定 |
| period_cycles | object[] | 否 | [] | 多档重置周期，见「多档重置周期」一节；为空数组表示清空已有档位（仅完整版）；仅 `quota_mode` 为 `independent` / `dual` 时参与判定 |
| multiplier_schedules | object[] | 否 | [] | 渠道级分时倍率，见「分时倍率」一节，对该渠道下所有模型生效，模型自己也配了分时档位时以模型为准（渠道档只补模型留空的维度）；为空数组表示不配置（仅完整版） |
| force_include_usage | bool | 否 | true | 流式请求时向上游发送 `stream_options.include_usage`，设为 false 可兼容不支持该参数的上游（如微软） |
| auto_sync_models | bool | 否 | false | 参与上游模型定时同步：开启后系统设置里的定时任务会按间隔拉取该渠道上游 `/models`，**双向同步**——自动创建本地缺失的模型（别名与真实模型同名），并自动软删除上游已不存在的本地模型（软删除后别名无其它启用实例时同步清理白名单）；新建的非公开模型写入自动接收白名单。未开启或渠道禁用时不参与。设置页的「立即同步一次」同样只处理开启该开关的启用渠道 |
| auto_sync_exclude | string[]\|null | 否 | null | 要跳过的上游模型 ID 列表，**对所有同步入口生效**（定时任务、单渠道/批量同步、设置页「立即同步一次」），且**对创建与删除同时生效**（命中的模型既不自动创建、也不自动删除，视为管理员手动维护）；不影响渠道的「上游模型」选择器，也不影响在模型管理中手动创建模型。**请求传字符串数组，响应返回 JSON 字符串数组文本或 `null`**（非空响应形如 `"[\"text-embedding-*\"]"`）；支持 `*` 通配、忽略大小写，最多 50 条、单条最长 255 字符；传 `[]` 或 `null` 清空。库中值损坏或超出限制时按 fail-closed 处理（不按「不排除」执行）：单渠道同步返回 400，批量接口把该渠道记为 `ok=false`，定时任务跳过该渠道并记录日志（同一份异常名单只记一次） |
| request_body_omit | array\|null | 否 | null | 渠道级请求体字段剔除列表，字符串数组，元素为要从上游请求体中删除的**顶层**字段名（如 `["metadata"]`）。发往该渠道上游的所有请求都会先删除这些字段，用于兼容不接受特定字段的上游（如智谱不接受 `metadata`）。最多 16 项，单个字段名最长 64 字符且须为 `[A-Za-z_][A-Za-z0-9_]*` 形态的顶层字段名（不支持 `a.b`、`a[0]` 这类嵌套路径写法）；重复项自动去重，空字符串项被忽略。`model`、`messages`、`input`、`contents`、`prompt`、`system`、`stream` 承载请求语义，不允许剔除。留空或 null 表示不剔除。读取时容错：脏数据或含非法项时整份退回「不剔除」。`other` 通用转发路径请求体原样转发，该配置对其不生效 |
| header_mappings | object[]\|null | 否 | null | 渠道级请求头映射，元素形如 `{"from":"x-session-id","to":"X-Opencode-Session"}`，表示把客户端请求里的 `from` 头**改名**后以 `to` 发往该渠道上游，值始终取自客户端。用于不同客户端与上游对同一语义使用不同头名的场景（如客户端的 `X-Session-Id` 映射成上游要的 `X-Opencode-Session`）。最多 10 项；两端名称须为 HTTP token 字符、最长 128 字符，且至少一端需带连字符（两端都不带时大概率是把源与目标写反了，写反会表现为「配了不生效」）；`to` 不允许是 `Authorization`、`X-Api-Key`、`Host`、`Content-Type`、`User-Agent` 等网关托管头，也不允许是 `X-Forwarded-For`、`X-Real-IP`、`X-Forwarded-Host`、`Forwarded`、`CF-Connecting-IP`、`X-Original-URL`、`Sec-Fetch-*` 这类转发链元数据（与 `custom_headers` 同一份黑名单），`to` 大小写不敏感地不允许重复。客户端未携带 `from`、或携带的 `from` 值为空时不下发 `to`，网关不会凭空造值。生效路径：标准转发（`chat_completions` / `responses` / `embeddings` / `images` / `anthropic_messages`）、`/api/v1/images/edits`、`other` 透传。优先级低于托管字段，高于 `custom_headers`；`other` 透传路径下会覆盖客户端的同名透传值。模型测试与模型列表探测不携带客户端请求，故不生效。读取时容错：脏数据逐项丢弃，非法项不影响其余项 |
| models | array | 否 | [] | 初始模型列表 |

`models` 初始模型字段：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| alias | string | 是 | | 客户端调用时的模型名 |
| real_model | string | 是 | | 上游真实模型名 |
| upstream_protocol | enum | 否 | 渠道第一个协议 | `chat_completions` / `anthropic_messages` / `responses` / `embeddings` |
| supported_protocols | string[] | 否 | 渠道全部协议 | 模型可用协议，须为渠道 `supported_protocols` 的子集。入站协议在可用协议中时直接透传，否则使用 `upstream_protocol`。该默认值仅适用于手动创建；上游同步接口按单协议规则创建（见「同步上游模型」章节） |
| copilot_compatibility | bool | 否 | false | 启用 GitHub Copilot 兼容模式，规范化 tool_calls 返回并过滤未声明的工具调用 |
| is_public | bool | 否 | true | false 时仅白名单用户可访问 |
| enabled | bool | 否 | true | 是否启用 |
| weight | int | 否 | 1 | 路由权重 |
| token_multiplier | number | 否 | 1 | Token 用量倍率（0~100） |
| request_multiplier | number | 否 | 1 | 请求次数倍率（0~100） |
| max_concurrency | int | 否 | 0 | 模型级最大并发数，0 表示不限制 |
| quota_mode | enum | 否 | "follow_group" | 配额模式：`follow_group`（跟随用户组）/ `bypass_group`（绕过用户组）/ `independent`（独立配额）/ `dual`（双重限制） |

### PUT /api/admin/channels/:id

更新渠道，所有字段可选。

**认证:** 管理员

> `api_key_private` 控制渠道「仅添加人可见」：由添加人或无添加人渠道的任意管理员切换；无添加人渠道被首次开启时，操作者自动成为添加人（`created_by`）。开启后仅添加人可查看与修改 `api_key`，非添加人提交的 `api_key` 会被忽略并保留原值；非添加人提交的 `api_key_private` 变更也会被忽略。响应中 `api_key` 遵循「仅添加人可见」规则（可见时返回脱敏值），并附带 `can_view_api_key`、`can_manage_api_key_privacy`。

> `api_key` 省略或回传列表返回的脱敏值时视为未修改并保留服务端原密钥；传空字符串表示清空密钥；提交新的明文值则覆盖。对有权修改密钥的调用方，以 `****` 开头的提交值若不是当前密钥的脱敏值，返回 400「API Key 不能是脱敏展示值」，避免把展示值当作真实密钥落库；非添加人提交的 `api_key` 仍按「忽略并保留原值」处理，不返回 400。

> 无添加人渠道指 `created_by` 为空，或其指向的用户已被删除、停用或不再是管理员（渠道不会因此被永久冻结，任意管理员可接管）。无添加人的私有渠道由本次修改者接管为新的添加人。公共渠道的 `created_by` 不会因为添加人失效而被清空，归属信息保留。开启 `api_key_private` 后，非添加人不能修改该渠道的 `base_url` 与 `proxy_url`（否则可把地址指向自己的服务器再借密钥读取接口取出密钥），违反时返回 403。


**请求体:** 与 POST 相同，所有字段均为可选。`force_include_usage` 变更对后续新请求立即生效，不影响已建立的连接。`auto_sync_models` 字段缺席保持原值，切换后下一轮定时同步即按新范围执行。`auto_sync_exclude` 字段缺席保持原值，传 `[]` 或 `null` 清空排除名单。`proxy_url` 传空字符串可清空代理配置。`custom_headers` 字段缺席时保持原值，传 `{}` 或 `null` 整份清空（与其它可清空字段一致）。`header_mappings` 字段缺席时保持原值，传 `[]` 或 `null` 整份清空。`request_body_omit` 字段缺席时保持原值，传 `[]` 或 `null` 清空剔除配置。`period_cycles` 字段缺席时保持原值，传 `[]` 清空所有周期档。`multiplier_schedules` 字段缺席时保持原值，传 `[]` 或 `null` 清空渠道级分时倍率。

**模型同步:**

- 禁用渠道（`enabled` 由任意状态变为 `false`）时，该渠道下所有未删除模型同步置为禁用。
- 启用渠道（`enabled` 由 `false` 变为 `true`）时，该渠道下协议在 `supported_protocols` 范围内的未删除模型同步置为启用；协议不被支持的模型保持禁用。
- 渠道已处于启用状态时再次更新其他字段，不会改动模型的启用状态。
- 启用渠道时若已存在使用未被支持协议的启用模型，返回 400「该渠道下存在使用未被保留协议的启用模型」。
- 管理员对任意渠道执行创建、更新或删除操作后，系统会扫描并彻底禁用所有已到过期时间（`expires_at`）的启用渠道，并级联禁用其模型；同时也会扫描并禁用所有已到过期时间（模型自身 `expires_at`）的启用模型。
- 模型清理不随渠道更新自动触发，只能由管理员在「渠道与模型管理」页手动执行上游已下架模型清理。

### DELETE /api/admin/channels/:id

软删除渠道及其所有模型。

**认证:** 管理员

### GET /api/admin/channels/:id/api-key

按需取回单个渠道的 API Key 明文。列表、创建与更新响应始终只返回脱敏值，明文只在此接口单次返回，避免明文随列表批量下发后在浏览器侧长期驻留。

**认证:** 管理员，仅限 Web 会话（API Key 调用返回 403）

> 可见性判定与列表、更新响应完全一致：`api_key_private` 为 0 的渠道任意管理员可取；为 1 的渠道仅添加人可取；无添加人（`created_by` 为空，或其指向的用户已失效）的渠道任意管理员可取。无权限时返回 403「该渠道的 API Key 仅添加人可见」。

**响应 (200):**
```json
{
  "data": {
    "api_key": "sk-xxxxxxxxxxxxxxxx"
  }
}
```

> 渠道未配置密钥时 `api_key` 为空字符串。渠道不存在返回 404。

### POST /api/admin/channels/:id/test

测试渠道连通性，通过其第一个模型发送探测请求。

**认证:** 管理员

**响应 (200):**
```json
{
  "message": "渠道测试成功。",
  "data": {
    "channel_id": 1,
    "channel_name": "openai-main",
    "ok": true,
    "status": 200,
    "latency_ms": 1234,
    "body_preview": "..."
  }
}
```

### POST /api/admin/channels/probe-models

探测上游端点可用的模型列表。

**认证:** 管理员

**请求体:**
```json
{
  "channel_id": 1,
  "base_url": "https://api.openai.com/v1",
  "api_key": "sk-xxx",
  "user_agent": "OpenAI/JS 6.39.0"
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| channel_id | number | 否 | | 已保存渠道的 ID。传入时未显式提供的字段沿用该渠道已存配置，`api_key` 可回传列表返回的脱敏值 |
| base_url | string | 否 | | 上游 API 地址；`channel_id` 与 `base_url` 至少提供一个 |
| api_key | string | 否 | "" | 上游 API Key；传空或回传脱敏值时沿用渠道已存密钥 |
| user_agent | string | 否 | "" | 探测模型列表时使用的 User-Agent |
| proxy_url | string | 否 | "" | 探测模型列表时使用的 HTTP(S) 代理地址，留空表示直连 |
| custom_headers | object\|null | 否 | null | 本次探测使用的自定义 Header，键值对对象，校验规则同渠道创建/更新。**无状态探测**：只使用请求体传入的值，不读取渠道已存配置，传 `channel_id` 也不例外 |

> 推荐在编辑已有渠道时只传 `channel_id`，避免把明文密钥回传到接口。`channel_id` 不存在返回 404。

> 若该渠道开启了「仅添加人可见」（`api_key_private`）且当前管理员不是添加人，则不会使用渠道已存的密钥：必须显式提交明文 `api_key`，否则返回 403 与「该渠道的 API Key 仅添加人可用，请先填写 API Key 后再探测」。此举用于阻止非添加人借 `base_url`/`proxy_url` 把渠道密钥发往自己指定的地址。

> 未开启「仅添加人可见」的渠道，其密钥对所有管理员可用（列表接口只返回脱敏值，明文无法通过接口读取），因此提交 `channel_id` 并覆盖 `base_url`/`proxy_url` 时，库内明文密钥会发往该地址，这是「公开渠道」的既有取舍。

> 传入 `channel_id` 时沿用该渠道已存配置；本接口返回上游 `/models` 的完整列表，不读取渠道的 `auto_sync_exclude`（该名单只影响同步入口，选择器仍可展示被排除项）。

**响应 (200):**
```json
{ "data": ["gpt-4-turbo", "gpt-3.5-turbo"] }
```

### POST /api/admin/logs/cleanup

立即按保留天数手动清理日志，不等待定时任务。删除 `logs` 与 `email_send_log` 两张表中超过保留期的记录。

**认证:** 管理员

> 与定时任务的差别：本接口**不受** `log_auto_cleanup_enabled` 开关限制，用于「设了天数但只想手动清理」的场景。
>
> 删除采用与定时任务相同的分批策略（每批 5000 条、批次间让出 400ms），避免长事务阻塞网关。
>
> 超过保留期的失败邮件记录被删除后无法再经「重发失败邮件」补发。

**请求体:**

留空使用设置中的保留天数：

```json
{}
```

显式指定天数（前端「立即清理」按钮即用此形式，取表单当前值）：

```json
{ "days": 30 }
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| days | int | 否 | 设置中的 `log_retention_days` | 保留天数，合法范围 **1-3650**。**显式传 0 会被拒绝**（0 的语义是「不清理」，误传会删空整表）。省略时回落到设置值；若设置值也为 0 或超出范围，返回 400 并提示需显式传值 |

**响应示例:**

```json
{
  "message": "已清理 1234 条日志。",
  "data": { "deleted": 1234, "days": 30 }
}
```

`days` 回显本次实际生效的天数，`deleted` 为 `logs` 表删除行数（不含 `email_send_log`）。

**错误响应:**

- `400`：`days` 不在 1-3650 范围内，或未指定且系统设置的保留天数无效。
- `413`：请求体过大。
- `500`：清理过程中数据库报错（不中断网关运行，可重试）。

### POST /api/admin/channels/:id/prune-models

探测该渠道上游 `/models`，找出本地 `real_model` 已不存在的模型并批量软删除。

**认证:** 管理员

> 探测使用渠道自身配置的 `base_url`、`api_key`、`user_agent`、`proxy_url`，请求体不需要也不接受这些字段（避免密钥回传）。
>
> 判定规则：以 `real_model` 归一化（去首尾空格、忽略大小写）后是否存在于上游列表为准。`alias` 为 `*` 的兜底模型与 `real_model` 含 `*` 的模型**永不删除**。模型的启用状态、所属协议、渠道启用状态都不影响判定。

**请求体:**

预览（默认）：

```json
{ "dry_run": true }
```

执行删除：

```json
{ "dry_run": false, "ids": [7, 9, 12] }
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| dry_run | boolean | 否 | true | true 只返回对比结果，不修改任何数据；false 按 `ids` 执行软删除 |
| ids | int[] | `dry_run=false` 时必填 | | 要删除的模型 ID，必须属于该渠道且未删除，单次最多 2000 个 |

**预览响应 (200):**

```json
{
  "message": "发现 3 个上游已不存在的模型。",
  "data": {
    "channel_id": 2,
    "channel_name": "openai-main",
    "upstream_count": 42,
    "local_count": 15,
    "kept": 11,
    "skipped_wildcard": 1,
    "stale": [
      { "id": 7, "alias": "gpt-4", "real_model": "gpt-4-turbo", "enabled": 1, "alias_match": false }
    ],
    "missing_upstream": ["o3-mini"]
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| upstream_count | int | 上游返回并去重后的模型数 |
| local_count | int | 该渠道下未删除的模型总数，等于 `kept + stale.length + skipped_wildcard` |
| kept | int | 判定为上游仍存在的模型数 |
| skipped_wildcard | int | 被跳过的兜底模型数（`alias` 为 `*` 或 `real_model` 含 `*`） |
| stale | array | 待删除模型，字段为 `id` / `alias` / `real_model` / `enabled` / `alias_match`；`alias_match` 表示该 `alias` 仍在上游列表中（仅作提示，模型仍属待删除） |
| missing_upstream | string[] | 上游有、但本地 `real_model` 与 `alias` 都未引用的模型 ID（仅作提示） |

无待删项时 `stale` 为空数组，`message` 为 `上游模型与本地一致，无需清理。`。

**执行响应 (200):**

```json
{
  "message": "已删除 3 个模型。",
  "data": { "deleted": 3, "aliases_cleaned": 1 }
}
```

`aliases_cleaned` 为实际从用户组 / 用户模型白名单中移除的不同别名个数（仅当该别名已无其它启用且未删除的模型时才移除）。

**错误:**

| 状态码 | 说明 |
|:---|:---|
| 400 | 请求参数不正确 / 请选择要删除的模型 / 没有可删除的模型 |
| 404 | 渠道不存在 |
| 502 | 请求上游失败、上游返回非 2xx、上游响应非合法 JSON、未解析到任何模型 ID（此时不会修改任何数据） |

### POST /api/admin/channels/:id/sync-models

探测该渠道上游 `/models`，把上游存在但本地尚未创建的模型批量创建。

**认证:** 管理员，仅限 Web 会话

> 探测使用渠道自身配置的 `base_url`、`api_key`、`user_agent`、`proxy_url`、`custom_headers`，请求体不需要也不接受这些字段（避免密钥回传）。
>
> 判定规则：以 `real_model` 与 `alias` 归一化（去首尾空格、忽略大小写）后是否已在本地存在为准。新建模型的 `alias` 与 `real_model` 默认同名；`upstream_protocol` 与 `supported_protocols` 只取**一个**协议——渠道支持 `chat_completions` 时固定用它，否则取渠道列表的第一个。由此：上游为 chat 类协议时，`responses` / `anthropic_messages` 客户端仍可经网关转换到该上游协议；上游为 `embeddings` / `images` 时只有同协议客户端可用，不会被误路由；渠道只有 `other` 时模型按通用转发使用。多协议渠道里上游同时返回的图片/向量模型也会按这一协议创建，需要在模型管理中单独调整。`is_public` 缺省沿用系统设置 `default_model_is_public`，`enabled` 跟随渠道（渠道禁用时新建模型为禁用态）。
>
> 上游返回 `*`（通配兜底模型别名）时不会自动创建：兜底模型会放开任意模型选路，需要时由管理员在模型管理中显式创建。
>
> 本接口同样遵守渠道的自动同步排除名单：命中的上游模型不会出现在预览中，也不会被创建；名单损坏或超出限制时返回 400。仍需要该模型时请在模型管理中手动添加。
>
> `dry_run=false` 时**同时执行双向同步**：先软删除上游已不存在、且未被排除名单命中的本地模型（别名无其它启用实例时同步从用户组/用户白名单移除），再创建缺失项。删除不设「上游返回空列表即跳过」之类的安全阀。`ids` 只限定**创建**哪些缺失项，不影响删除范围。
>
> 创建后若存在开启「自动接收新模型」（`auto_whitelist_models=1`）、已启用且未删除的用户组，非公开模型别名会自动追加到这些组的模型白名单（仅并集追加，不覆盖已有别名）。

**请求体:**

预览（默认，不修改任何数据）：

```json
{ "dry_run": true }
```

执行同步：

```json
{ "dry_run": false, "ids": ["o3-mini", "gpt-4.1"] }
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| dry_run | boolean | 否 | true | true 只返回缺失项与待删项，不修改数据；false 先按待删项软删除上游已下架模型，再按其创建缺失模型 |
| ids | string[] | 否 | 全部缺失项 | 仅 `dry_run=false` 生效，限定要创建的模型 ID（必须属于缺失项），单次最多 2000 个。缺省表示创建全部缺失项；**显式传空数组返回 400**（不会退化成「全部」） |
| is_public | boolean | 否 | 系统设置 `default_model_is_public` | 覆盖新建模型的可见性 |

**预览响应 (200):**

```json
{
  "message": "上游发现 2 个本地尚未创建的模型。",
  "data": {
    "channel_id": 2,
    "channel_name": "openai-main",
    "upstream_count": 42,
    "local_count": 15,
    "missing": ["o3-mini", "gpt-4.1"]
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| upstream_count | int | 上游返回并去重后的模型数（已排除通配别名 `*`，仍包含被 `auto_sync_exclude` 命中而不会创建的模型） |
| local_count | int | 该渠道下未删除的模型总数 |
| missing | string[] | 上游有、但本地 `real_model` 与 `alias` 都未引用、且未被渠道 `auto_sync_exclude` 命中的模型 ID |
| excluded_count | int | 因命中渠道 `auto_sync_exclude` 而被从 `missing` 中扣除的模型数；无排除名单时为 0 |
| stale | object[] | 上游已不存在、将被自动软删除的本地模型（已跳过通配兜底模型与 `auto_sync_exclude` 命中项），字段为 `id` / `alias` / `real_model` / `enabled` / `alias_match`；`dry_run=false` 时按此清单删除 |

无缺失项且无待删项时 `missing` 与 `stale` 均为空数组，`message` 为 `上游模型均已在本地创建，无需同步。`。

**执行响应 (200):**

```json
{
  "message": "已同步创建 2 个模型，并写入 1 个用户组的模型白名单。",
  "data": {
    "created": 2,
    "whitelisted_aliases": 2,
    "whitelisted_groups": 1,
    "models": [ { "id": 88, "alias": "o3-mini", "real_model": "o3-mini", ... } ]
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| created | int | 本次创建的模型数 |
| whitelisted_aliases | int | 实际写入至少一个用户组的别名数（已滤除公开模型） |
| whitelisted_groups | int | 被更新的用户组数量 |
| models | object[] | 创建的模型行 |

> 本接口为**双向同步**：`dry_run=false` 时先按 `stale` 软删除上游已下架的模型（别名无其它启用实例时同步从用户组/用户白名单移除），再创建 `missing`。删除不设「上游返回空列表即跳过」之类的安全阀——上游返回什么就按什么删，请确保渠道的 `auto_sync_exclude` 覆盖需要手动维护的模型。

**错误:**

| 状态码 | 说明 |
|:---|:---|
| 400 | 请求参数不正确 / 请选择要同步的模型（`dry_run=false` 且显式传空数组）/ 没有可同步的模型（传入的 `ids` 全部不在缺失项内、已被排除名单过滤，或缺失项已被并发同步补齐）/ 渠道的自动同步排除名单无法解析 |
| 404 | 渠道不存在 |
| 502 | 请求上游失败、上游返回非 2xx、上游响应非合法 JSON、未解析到任何模型 ID（此时不会修改任何数据） |

### POST /api/admin/channels/sync-models

逐渠道拉取上游 `/models`，把本地尚未创建的模型批量创建，并软删除上游已不存在的本地模型（双向同步），新建的非公开模型写入开启「自动接收新模型」的用户组白名单。

**认证:** 管理员，仅限 Web 会话

> 定时任务在 `upstream_sync_enabled` 开启时执行同一套逻辑，但只覆盖**启用且开启「参与定时同步」（`auto_sync_models=1`）**的渠道；所有入口都会跳过各渠道 `auto_sync_exclude` 名单命中的上游模型。本接口用于手动全量、指定渠道或按同一范围触发（`designated_only`）。
>
> 探测使用各渠道自身配置的 `base_url`、`api_key`、`user_agent`、`proxy_url`、`custom_headers`，请求体不需要也不接受这些字段（避免密钥回传）。
>
> 判定规则：以 `real_model` 与 `alias` 归一化（去首尾空格、忽略大小写）后是否已在本地存在为准。新建模型的 `alias` 与 `real_model` 默认同名；`upstream_protocol` 与 `supported_protocols` 只取**一个**协议——渠道支持 `chat_completions` 时固定用它，否则取渠道列表的第一个。由此：上游为 chat 类协议时，`responses` / `anthropic_messages` 客户端仍可经网关转换到该上游协议；上游为 `embeddings` / `images` 时只有同协议客户端可用，不会被误路由；渠道只有 `other` 时模型按通用转发使用。多协议渠道里上游同时返回的图片/向量模型也会按这一协议创建，需要在模型管理中单独调整；`enabled` 跟随渠道（渠道禁用时新建模型为禁用态）；`is_public` 缺省沿用系统设置 `default_model_is_public`，也可用请求体 `is_public` 覆盖。
>
> 上游返回 `*`（通配兜底模型别名）时不会自动创建：兜底模型会放开任意模型选路，需要时由管理员在模型管理中显式创建。
>
> 创建后若存在开启「自动接收新模型」（`auto_whitelist_models=1`）、已启用且未删除的用户组，非公开模型别名会自动追加到这些组的模型白名单（仅并集追加，不覆盖已有别名）。

**请求体:**

```json
{ "dry_run": false, "channel_ids": [2, 5], "is_public": false }
```

按定时同步范围触发（只处理启用且开启 `auto_sync_models` 的渠道）：

```json
{ "dry_run": false, "designated_only": true }
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| dry_run | boolean | 否 | true | true 只返回各渠道缺失项与待删项，不写库；false 按 `stale` 软删除上游已下架模型、按 `missing` 创建模型并写入白名单 |
| channel_ids | int[] | 否 | 全部启用渠道 | 限定要同步的渠道，1-500 个；**显式传空数组返回 400**（不会退化成「全部」）。指定的渠道即使已禁用也会被同步，此时新建模型为禁用态 |
| designated_only | boolean | 否 | false | 只同步启用且开启「参与定时同步」（`auto_sync_models=1`）的渠道，与 `channel_ids` 互斥（同时传返回 400）；没有任何符合条件的渠道时返回 404 |
| is_public | boolean | 否 | 系统设置 `default_model_is_public` | 覆盖新建模型的可见性 |

**预览响应 (200):**

```json
{
  "message": "已探测 2 个渠道。",
  "data": {
    "dry_run": true,
    "channel_count": 2,
    "failed_channels": 0,
    "created": 0,
    "results": [
      {
        "channel_id": 2,
        "channel_name": "openai-main",
        "ok": true,
        "message": "发现 2 个待同步模型。",
        "upstream_count": 42,
        "local_count": 15,
        "missing": ["o3-mini", "gpt-4.1"]
      },
      {
        "channel_id": 5,
        "channel_name": "azure-backup",
        "ok": true,
        "message": "上游模型与本地一致。",
        "upstream_count": 20,
        "local_count": 20,
        "missing": []
      }
    ]
  }
}
```

**执行响应 (200):**

```json
{
  "message": "已同步 3 个模型，覆盖 2 个渠道。",
  "data": {
    "dry_run": false,
    "channel_count": 2,
    "failed_channels": 0,
    "created": 3,
    "results": [
      {
        "channel_id": 2,
        "channel_name": "openai-main",
        "ok": true,
        "message": "已同步创建 2 个模型。",
        "created": 2,
        "whitelisted_groups": 1
      },
      {
        "channel_id": 5,
        "channel_name": "azure-backup",
        "ok": true,
        "message": "已同步创建 1 个模型。",
        "created": 1,
        "whitelisted_groups": 0
      }
    ]
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| dry_run | boolean | 本次是否为预览 |
| channel_count | int | 实际处理的渠道数（含失败项） |
| failed_channels | int | `ok=false` 的渠道数 |
| created | int | 本次创建的模型总数，`dry_run` 时恒为 0 |
| deleted | int | 本次软删除的上游已下架模型总数，`dry_run` 时恒为 0 |
| results | object[] | 各渠道的处理结果，按渠道 ID 升序 |

`results` 每项字段：

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| channel_id | int | 渠道 ID |
| channel_name | string | 渠道名称 |
| ok | boolean | 该渠道是否处理成功 |
| message | string | 该渠道的结果说明；失败时为上游错误或异常描述 |
| upstream_count | int | 上游返回并去重后的模型数（已排除通配别名 `*`，仍包含被 `auto_sync_exclude` 命中而不会创建的模型；仅 `dry_run` 项返回） |
| local_count | int | 该渠道下未删除的模型总数（仅 `dry_run` 项返回） |
| missing | string[] | 上游有、但本地 `real_model` 与 `alias` 都未引用、且未被渠道 `auto_sync_exclude` 命中的模型 ID（仅 `dry_run` 项返回） |
| excluded_count | int | 因命中渠道 `auto_sync_exclude` 而被从 `missing` 中扣除的模型数，无排除名单时为 0（`dry_run` 项必有；执行项也会返回，用于说明「本轮为何没有创建」） |
| created | int | 该渠道本次创建的模型数（仅执行项返回） |
| deleted | int | 该渠道本次软删除的上游已下架模型数（仅执行项返回，无删除时为 0） |
| whitelisted_groups | int | 该渠道被更新白名单的用户组数量（仅执行项返回） |

> 渠道级失败不中断整体：上游拉取失败、预览阶段异常与创建时的执行异常都记为该渠道 `ok=false`，其余渠道继续处理；执行模式下一旦有渠道失败，`message` 变为 `已同步 X 个模型、删除 Y 个，N 个渠道失败。`（`dry_run` 的 `message` 固定为 `已探测 N 个渠道。`）。
>
> 执行模式为**双向同步**：先按 `stale` 软删除上游已下架的模型（别名无其它启用实例时同步清理白名单），再创建 `missing`。删除不设「上游返回空列表即跳过」之类的安全阀——上游返回什么就按什么删，请确保渠道的 `auto_sync_exclude` 覆盖需要手动维护的模型。
>
> `dry_run` 项返回 `upstream_count` / `local_count` / `missing`，执行项返回 `created` / `deleted` / `whitelisted_groups`，两组字段互不重叠；失败的渠道只有 `channel_id` / `channel_name` / `ok` / `message`。
>
> 预览已确认无缺失且无待删的渠道在执行模式下 `ok=true`，`message` 为 `上游模型与本地一致。`；若缺失项全部被排除名单过滤则改为 `上游缺失的 N 个模型已被自动同步排除名单过滤。`。这两种情况都不返回 `created` / `whitelisted_groups`；只有在「预览有缺失、写入前重算时被其它同步抢先补齐」时才返回 `缺失模型已被并发同步补齐。`
>
> 全部渠道都没有创建任何模型、但有缺失项被排除名单过滤时，顶层 `message` 为 `上游缺失的 N 个模型已被自动同步排除名单过滤，覆盖 M 个渠道。`，而不是「上游模型与本地一致」。
>
> 渠道的 `auto_sync_exclude` 损坏或超出限制时，该渠道以 `ok=false` 返回（HTTP 仍为 200，遵循渠道级失败不中断约定），`message` 为 `渠道的自动同步排除名单无法解析，请先修正或清空该字段`。

**错误:**

| 状态码 | 说明 |
|:---|:---|
| 400 | 请求参数不正确 / 请选择要同步的渠道（显式传空数组）/ 不能同时指定 `channel_ids` 与 `designated_only` |
| 404 | 没有可同步的渠道（`channel_ids` 指定的渠道都不存在或已删除，或没有任何启用渠道）；`designated_only` 时为「没有参与定时同步的渠道」（没有启用且开启该开关的渠道） |

---

## 管理接口 - 模型管理

### GET /api/admin/models

获取所有模型列表。

**认证:** 管理员

### POST /api/admin/models

创建模型映射。

**认证:** 管理员

**请求体:**
```json
{
  "alias": "gpt-4",
  "real_model": "gpt-4-turbo",
  "channel_id": 1,
  "upstream_protocol": "chat_completions",
  "supported_protocols": ["chat_completions"],
  "is_public": true,
  "enabled": true,
  "weight": 1,
  "token_multiplier": 1.5,
  "request_multiplier": 1,
  "quota_mode": "independent",
  "quota_tokens": 1000000,
  "quota_requests": null,
  "period_cycles": [
    { "seconds": 86400, "quota_tokens": 500000, "quota_requests": null }
  ],
  "multiplier_schedules": [
    { "days": [1, 2, 3, 4, 5], "start": "00:00", "end": "08:00", "token_multiplier": 0.5, "request_multiplier": null }
  ],
  "supports_vision": false
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| alias | string | 是 | | 客户端调用时的模型名 |
| real_model | string | 是 | | 上游真实模型名 |
| channel_id | int | 是 | | 所属渠道 ID |
| upstream_protocol | enum | 否 | chat_completions | `chat_completions` / `anthropic_messages` / `responses` / `embeddings` / `images`。各协议对应的上游路径：`chat_completions` → `/chat/completions`，`anthropic_messages` → `/messages`，`responses` → `/responses`，`embeddings` → `/embeddings`，`images` → `/images/generations`（`/images/edits` 由 multipart 网关单独处理） |
| supported_protocols | string[] | 否 | 渠道全部协议 | 模型可用协议，须为渠道 `supported_protocols` 的子集。入站协议在可用协议中时直接透传，否则使用 `upstream_protocol`。该默认值仅适用于手动创建；上游同步接口按单协议规则创建（见「同步上游模型」章节） |
| copilot_compatibility | bool | 否 | false | GitHub Copilot 兼容模式；开启后会映射 OpenAI 风格 thinking 参数与 vLLM/Qwen thinking 参数，规范化工具调用，并将文本形式的 `<tool_call>` 转换为结构化工具调用 |
| supports_vision | bool | 否 | false | 标记该模型支持图片（多模态）输入；开启「图片自动路由到识图模型」后，网关会优先将含图片的请求路由到标记此项的模型 |
| is_public | bool | 否 | true | false 时仅白名单用户可访问 |
| weight | int | 否 | 1 | 路由权重（越大流量越多） |
| max_concurrency | int | 否 | 0 | 模型级最大并发数，0 时继承渠道配置；实际生效值为 min(模型并发, 渠道并发) |
| token_multiplier | float | 否 | 1 | Token 计费倍率：实际扣量 = 使用量 x 倍率 |
| request_multiplier | float | 否 | 1 | 请求计费倍率：实际扣量 = 请求次数 x 倍率 |
| quota_mode | enum | 否 | follow_group | `follow_group`：跟随用户组限制；`bypass_group`：跳过用户组配额和速率限制；`independent`：跳过用户组限制，使用模型自身配额；`dual`：受用户组配额和速率限制，同时受模型自身配额限制 |
| ua_restrictions | string | 否 | "" | 模型级 User-Agent 限制规则 JSON 数组，留空表示不限制（完整版功能，最长 20000 字符） |
| system_prompt | string\|null | 否 | null | 模型级前置系统提示词，最长 20000 字符，留空或 `null` 表示不注入。转发前按上游协议**前置合并**并保留客户端已有内容：`chat_completions` 合并到首条 `system` 消息（无则头部插入；若该消息 `content` 为数组形态则另插一条，不破坏原有结构）；`responses` 合并到 `instructions`（`prompt + "\n\n" + existing`，**仅当 `instructions` 为字符串或缺席时生效**，数组/对象形态保持原样不注入）；`anthropic_messages` 合并到顶层 `system`（字符串直接前置拼接，blocks 形态前插一个纯文本块并保留原块 `cache_control` 等标注）；`embeddings`、`images` 与 `other` 无 system 概念，不注入。每次上游重试都按当前路由的模型配置重新计算，不修改客户端原始请求，因此重试切到其它模型时不会残留上一次的注入内容。注入内容计入上游 prompt tokens，本地 token 预估基于客户端原始请求、不含注入内容 |
| retry_status_codes | int[]\|null | 否 | null | 模型级触发换渠道的状态码列表，元素取值 400-599，最多 64 个，保存时去重升序。用途与渠道级 `retry_status_codes` 相同，但**优先级更高**：同一渠道下不同模型可能来自上游更上一级的不同子渠道，返回的状态码语义不一致，可在此按模型单独声明。留空或 `null` 表示沿用所属渠道的配置，渠道也留空则用全局默认。判定只看状态码，不解析响应报文内容 |
| expires_at | string\|null | 否 | null | 过期时间（本地 datetime，如 `2026-08-01T00:00`），null 或留空表示永不过期；到达该时间后该模型在路由中自动不可用，管理员对任意渠道或模型执行操作后，已过期模型会被自动禁用 |
| quota_tokens | int\|null | 否 | null | 模型总 Token 配额（仅 `independent` / `dual` 模式生效），null 表示不限制 |
| quota_requests | int\|null | 否 | null | 模型总请求配额（仅 `independent` / `dual` 模式生效），null 表示不限制 |
| period_cycles | object[] | 否 | [] | 多档重置周期，见「多档重置周期」一节；为空数组表示清空已有档位（仅完整版） |
| multiplier_schedules | object[] | 否 | [] | 分时倍率，见「分时倍率」一节；为空数组表示清空所有时段（仅完整版） |

### PUT /api/admin/models/:id

更新模型，所有字段可选。

**认证:** 管理员

**请求体:** 各字段含义同 POST。`period_cycles` / `multiplier_schedules` 字段缺席时保持原值，传 `[]` 清空；`retry_status_codes` 字段缺席时保持原值，传 `null` 或 `[]` 清空并回落渠道级配置。

### DELETE /api/admin/models/:id

软删除模型。

**认证:** 管理员

### POST /api/admin/models/:id/test

测试指定模型，发送探测请求。

**认证:** 管理员

**响应 (200):**
```json
{
  "message": "模型测试成功。",
  "data": {
    "model_id": 1,
    "model_alias": "gpt-4",
    "real_model": "gpt-4-turbo",
    "channel_id": 1,
    "channel_name": "openai-main",
    "ok": true,
    "status": 200,
    "latency_ms": 1234,
    "summary": "响应摘要",
    "body_preview": "..."
  }
}
```

---


## 管理接口 - 兑换码管理

> 兑换码有两种类型（`kind`）：**额度券**（`quota`）用于生成「定向额度」，仅当请求命中所限定的渠道与模型时才扣减，不占用用户全局配额；**重置券**（`reset`）不发放任何额度，唯一效果是把核销者自己的多档周期用量清零，使周期额度重新起算，因此与额度体系彼此独立。
>
> 兑换码功能为完整版专属（`redeemCode`），且受系统设置 `runtime_features.redeemCode` 运行时开关控制，关闭时与精简版一致返回 404。额度券明确限定的渠道/模型会作为该用户的访问授权来源（兑换即授权）：额度有效期内用户可获得限定的渠道/模型访问权，额度用尽/过期/兑换码停用后自动回收；未限定的部分保持用户原有权限，不扩大也不缩小。重置券不产生额度，因此不参与授权判定。
>
> **授权按「(渠道, 别名) 配对」判定**，而不是把渠道与别名各自并入白名单。用户可访问某个 (渠道, 别名) 组合，当且仅当满足以下任一条：
>
> 1. 命中用户组/用户白名单区域 —— 组或用户已授予该渠道（或渠道不限）**且**该别名在其模型白名单内；
> 2. 命中某张有效定向额度的配对区域 —— 该额度的 `allowed_channel_ids` 覆盖该渠道（空 = 任意渠道）**且** `allowed_model_aliases` 覆盖该别名（空 = 任意别名）。
>
> 注意两个维度的空值语义按来源区分：**用户组/用户白名单里的空别名表示「不额外授权非公开模型」**（公开模型不受白名单限制，单独放行）；**兑换额度的空限定表示「不限」**（空别名 = 任意别名，空渠道 = 该额度不限制渠道，与计费侧一致）。
>
> 用户实际可用的渠道集合为「用户组渠道白名单 ∪ 额度显式列出的渠道」（组渠道白名单为空表示不限渠道，管理员不受此限制），因此额度只在显式列出渠道时才能把用户带到组白名单之外的渠道；额度渠道不限时不会扩大该用户可用渠道，组渠道白名单之外的渠道会被判定为无可用渠道并返回 403（该别名在任何启用渠道都没有可用路由时为 404）。
>
> 举例：一张限定「渠道 9 + 别名 A」的兑换码，只授予 `A@渠道9` 这一个组合；不会让用户在组内其他渠道上使用别名 A，也不会让用户在渠道 9 上使用其他别名（组白名单之外的）。该判定与计费侧 `findMatchingRedeemBalance` 共用同一份实现，模型列表、配额页展示与网关选路均按同一规则过滤。

### POST /api/admin/redeem-codes

批量生成兑换码。一次生成 N 个共享同一套渠道/模型限定与额度的兑换码，归入同一批次（`batch_id`）。

兑换码分为两种类型，由 `kind` 指定：

- `quota`（额度券，默认）：向核销者发放一笔定向额度。
- `reset`（重置券）：**不发放任何额度**，唯一效果是把核销者自己的周期用量清零，使周期额度重新起算。重置券不接受 `token_quota`、`request_quota` 与 `period_cycles`。

**认证:** 管理员

**请求体:**

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| count | int | 是 | 生成数量，1-1000 |
| kind | string | 否 | `quota`（默认）或 `reset`，重置券不发放额度 |
| token_quota | int | 否 | Token 额度，与 request_quota、period_cycles 至少填一项；`kind=reset` 时必须留空 |
| request_quota | int | 否 | 请求额度；`kind=reset` 时必须留空 |
| period_cycles | object[] | 否 | 重置周期额度，见「多档重置周期」一节；核销时随额度一起下发到用户持有的定向额度（仅完整版）。`kind=reset` 时忽略 |
| allowed_channel_ids | int[] | 否 | 限定渠道 ID 列表，空表示不限制 |
| allowed_model_aliases | string[] | 否 | 限定模型别名列表，空表示不限制；按「别名是否存在于 models 表且未删除」校验，禁用模型的别名同样可限定 |
| allowed_group_ids | int[] | 否 | 限定用户组 ID 列表，仅列表内用户组的成员可兑换；空表示不限制。不传与 `[]` 等价，均为不限制 |
| expires_at | string \| null | 否 | 有效期，接受 `YYYY-MM-DD`、`YYYY-MM-DD HH:MM[:SS[.SSS]]` 以及 `T`/空格分隔的 ISO 写法（如 `2026-12-01T00:00:00Z`）；不带时区后缀按 UTC 解释；须晚于当前时间。不传、`null`、空串或纯空白串都表示长期有效 |
| max_uses | int | 否 | 每个码最多兑换次数，0 表示不限（默认 1） |
| note | string | 否 | 备注，最长 500 字符 |

未列出的字段会被忽略，不会返回 400（字段名写错时会按默认值生成，例如拼错的 `expires_at` 会生成长期有效的码）。

`kind=reset` 时若同时传入 `token_quota` 或 `request_quota`，返回 400（重置券与额度是两条独立的语义，混填会导致意图不明）。

`allowed_channel_ids` / `allowed_model_aliases` / `allowed_group_ids` 中的无效项（不存在的渠道、模型别名或用户组）会被**丢弃而非报错**，落库只保留有效项；响应的 `warnings` 数组按「渠道 → 模型别名 → 用户组」顺序列出被忽略的项。三类来源均去重：同一无效渠道 ID、同一无效模型别名、同一无效用户组 ID 重复出现时，各只提示一次。例外：`allowed_group_ids` **非空但全部无效**时返回 400 `所有限定用户组均不存在，请检查用户组 ID`（避免「限定这些组」被静默落库为空数组、变成对所有人开放）；空数组 `[]` 仍表示不限制。

**响应 (201):**
```json
{
  "message": "已生成 10 个兑换码。",
  "data": {
    "batch_id": "1725000000000-a1b2c3d4",
    "codes": ["XXXX-XXXX-XXXX", "..."]
  },
  "warnings": ["以下用户组不存在，已忽略: 3, 5"]
}
```

> `warnings` 为可选字段，无被忽略项时不出现。`count` 超过 1000 返回 400 `请求参数不正确`。
> 每次生成都会创建一个新批次；响应里的 `batch_id` 可用于后续按批次查询（`GET`）、停用/启用（`PUT`）或删除（`DELETE`）。同一次生成的兑换码共享该批次。

### GET /api/admin/redeem-codes

分页查询兑换码列表，按码聚合当前有效持有人数与已用额度。

`redeemed_users` 为该码当前仍持有有效定向额度的人数（已用尽/已过期/所属兑换码已停用的额度不计入），`used_tokens_sum` / `used_requests_sum` 为该码**全部**已发放额度的累计已用（不区分额度是否仍有效，故停用码也可能有非零累计值）；
剩余额度 = `token_quota` - `used_tokens_sum`（`token_quota` 为 null 表示不限，不做扣减统计）；该值只反映已发放额度的累计消耗，兑换码停用或过期后不再代表用户可领取的量。
注意 `used_count` 是**兑换次数**，与 `max_uses` 配对；额度余量看 `used_tokens_sum`，两者不是一回事。

**认证:** 管理员

**查询参数:**

| 参数 | 类型 | 默认值 | 说明 |
|:---|:---|:---|:---|
| limit | 1-100 | 20 | 每页数量 |
| offset | int | 0 | 偏移量 |
| keyword | string | | 按兑换码模糊搜索 |
| batch_id | string | | 按批次精确筛选，可与 `keyword` 叠加；批次号由生成响应或列表返回 |

**响应 (200):**
```json
{
  "data": [
    {
      "id": 1,
      "code": "XXXX-XXXX-XXXX",
      "batch_id": "1725000000000-a1b2c3d4",
      "kind": "quota",
      "token_quota": 1000000,
      "request_quota": null,
      "period_cycles": "[{\"id\":\"c1\",\"seconds\":86400,\"quota_tokens\":100000,\"quota_requests\":null,\"used_tokens\":0,\"used_requests\":0,\"reset_at\":null}]",
      "allowed_channel_ids": "[1]",
      "allowed_model_aliases": "[\"gpt-4o\"]",
      "allowed_group_ids": "[2]",
      "expires_at": null,
      "enabled": 1,
      "max_uses": 1,
      "used_count": 0,
      "note": null,
      "created_by": 1,
      "created_by_username": "admin",
      "redeemed_users": 2,
      "used_tokens_sum": 300,
      "used_requests_sum": 10,
      "created_at": "..."
    }
  ],
  "paging": { "limit": 20, "offset": 0, "total": 1 }
}
```

> `created_by_username` 来自 `users` 左连接，创建人已被删除时为 null。
> `allowed_channel_ids` / `allowed_model_aliases` / `allowed_group_ids` 为原样返回的 JSON 字符串（非数组）；`allowed_group_ids` 存限定用户组 ID，历史数据为 null 时表示未设置（即不限制），空数组字符串 `"[]"` 同样表示不限制。
> 分页按 `GROUP BY redeem_codes.id` 聚合，一个码对应多条额度不会放大 `paging.total`。

### PUT /api/admin/redeem-codes

启用 / 停用指定兑换码，支持单个、批量或按批次。

**认证:** 管理员

**请求体:**

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| codes | string[] | 否 | 批量启停的兑换码列表（与 code、batch_id 三选一），一次最多 500 个 |
| code | string | 否 | 单个兑换码（与 codes、batch_id 三选一） |
| batch_id | string | 否 | 批次号，按整批启停（与 codes、code 三选一）；整批操作不受 500 个上限约束 |
| enabled | boolean | 是 | 是否启用 |

**响应 (200):** `{ "message": "已停用 5 个兑换码。" }`

> 不存在的目标按类型区分：`codes` 批量列表中不存在的兑换码被忽略，不报错；`code` 单条不存在返回 404 `兑换码不存在`；`batch_id` 对应批次不存在返回 404 `批次不存在`。
> 停用即召回：该批次所有兑换码立即不可兑换，已发放但未用完的定向额度同时失效（授权与计费侧均按 `redeem_codes.enabled` 过滤）；核销记录保留，重新启用后未过期且未用尽的额度恢复可用。
> `codes`、`code`、`batch_id` 按非空目标计数：空数组、空串、纯空白串视为未传；同时传多个非空目标返回 400。`batch_id` 最长 64 字符。

### DELETE /api/admin/redeem-codes

批量删除兑换码，同时删除其相关的定向额度与核销记录；支持按批次删除。

**认证:** 管理员

**请求体:**

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| codes | string[] | 否 | 批量删除的兑换码列表（与 code、batch_id 三选一），一次最多 500 个 |
| code | string | 否 | 单个兑换码（与 codes、batch_id 三选一） |
| batch_id | string | 否 | 批次号，按整批删除（与 codes、code 三选一）；整批操作不受 500 个上限约束 |

**响应 (200):** `{ "message": "已删除 5 个兑换码。" }`

> 不存在的目标按类型区分：`codes` 批量列表中不存在的兑换码被忽略，不报错；`code` 单条不存在返回 404 `兑换码不存在`；`batch_id` 对应批次不存在返回 404 `批次不存在`。
> `codes`、`code`、`batch_id` 按非空目标计数：空数组、空串、纯空白串视为未传；同时传多个非空目标返回 400。`batch_id` 最长 64 字符。
> 删除不可恢复，相关定向额度与核销记录一并物理删除；按批次删除适合清理误生成的整批兑换码，若只是要收回权限请使用 `PUT` 停用整批。

### GET /api/admin/redeem-codes/{id}

获取兑换码详情及其核销（兑换）记录。`data` 与列表接口同形，额外带上 `created_by_username` 与聚合用量。

**认证:** 管理员

**查询参数:**

| 参数 | 类型 | 默认值 | 说明 |
|:---|:---|:---|:---|
| limit | 1-100 | 20 | 核销记录每页数量 |
| offset | int | 0 | 核销记录偏移量 |

**响应 (200):**
```json
{
  "data": {
    "id": 1,
    "code": "XXXX-XXXX-XXXX",
    "batch_id": "1725000000000-a1b2c3d4",
    "token_quota": 1000000,
    "request_quota": null,
    "max_uses": 5,
    "used_count": 2,
    "allowed_group_ids": "[2]",
    "created_by_username": "admin",
    "redeemed_users": 2,
    "used_tokens_sum": 300,
    "used_requests_sum": 10,
    "expires_at": null,
    "note": "活动赠码",
    "enabled": 1,
    "created_at": "..."
  },
  "redemptions": {
    "data": [
      {
        "id": 1,
        "code_id": 1,
        "user_id": 2,
        "redeemed_at": "...",
        "code": "XXXX-XXXX-XXXX",
        "username": "user1",
        "token_quota": 1000000,
        "request_quota": null,
        "used_tokens": 300,
        "used_requests": 10,
        "expires_at": null
      }
    ],
    "total": 1
  }
}
```

> 每条核销记录的剩余额度按 `token_quota - used_tokens`（`request_quota - used_requests`）计算，额度为 null 表示不限。

### PATCH /api/admin/redeem-codes/{id}

编辑单个兑换码。遵循**只增不减**原则：额度与有效期只允许放宽，避免下调后已兑换用户的余量凭空变小。
字段变更会原样应用到该码已发放的定向额度上（只放宽不收紧，不会让已兑换用户余量变小）。

限制规则：

- `token_quota` / `request_quota`：只允许上调；原值为有限额度时不允许改成 `null`（不限）。`null` 是最宽形态，放宽到不限请停用旧码并重新生成
- `max_uses`：只允许放宽（`0` 为不限，属最宽），且不能小于 `used_count`
- `expires_at`：格式与 POST 相同（不带时区后缀按 UTC 解释）；只允许延长、且必须晚于当前时间（避免设出一个立刻失效的码）；不能早于已发放额度的过期时间，已发放额度的有效期无法解析时同样拒绝；已发放额度为长期有效（null）时不允许改为有限期；不允许改为 `null`、空串或纯空白串（`null` 会让 SQL 原子核销的过期判定被豁免，等于给额度开了永久有效口子；空串是非法时间值，SQLite 下会让核销条件恒不成立、码永远兑换不了，MySQL 严格模式下直接写入失败）
- `code` / `batch_id` / `kind` / `period_cycles` / `allowed_channel_ids` / `allowed_model_aliases` **不在白名单**，传入会返回 400；其余未列出的字段同样按未知字段拒绝
- `allowed_group_ids`：可编辑。不传该字段表示**不修改**；传 `[]` 表示清空限定（恢复为不限）；传非空数组则整体替换为列表内有效用户组（可增可减，只影响之后的兑换，不影响已发放额度）。无效组 ID 会被丢弃并在响应 `warnings` 中提示（与 POST 相同，同一无效 ID 重复出现只提示一次），落库只保留有效项；**非空但全部无效**时返回 400 `所有限定用户组均不存在，请检查用户组 ID`
- 不传任何字段返回 400

`period_cycles` 不再可编辑：兑换码的周期档改为只在创建时配置（且仅额度券可配），已发放额度上的周期档不再随码行调整。类型 `kind` 亦不可修改，需要另一种类型请停用旧码并重新生成。

**认证:** 管理员

**请求体（至少一项）:**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| note | string \| null | 备注，最长 500 字符 |
| enabled | boolean | 是否启用 |
| expires_at | string \| null | 有效期（格式同 POST，须晚于当前时间）。要保留长期有效就不传该字段；传 `null`、空串或纯空白串等同于清空有效期，会被拒绝并返回 400「有效期不能为空；如需永久有效请重新生成兑换码」 |
| max_uses | int | 最多兑换次数，0 表示不限 |
| token_quota | int \| null | Token 额度，null 表示不限 |
| request_quota | int \| null | 请求额度，null 表示不限 |
| allowed_group_ids | int[] | 限定用户组 ID 列表；不传不改，传 `[]` 清空为不限，非空整体替换（无效组 ID 丢弃并在 warnings 提示） |

**响应 (200):**
```json
{
  "message": "兑换码已更新。",
  "data": { "...": "更新后的兑换码详情（同 GET 详情）" },
  "warnings": ["以下用户组不存在，已忽略: 3"]
}
```

> `warnings` 为可选字段，仅在 `allowed_group_ids` 含被丢弃的无效组时出现。

**错误 (400):** `{ "error": { "message": "Token 额度只能上调，不能下调；如需下调请停用旧码并重新生成" } }`、`{ "error": { "message": "有效期不能为空；如需永久有效请重新生成兑换码" } }`

**错误 (404 语义):** 兑换码不存在时返回 400 `兑换码不存在`

### DELETE /api/admin/redeem-codes/{id}

删除指定兑换码，同时删除其相关的定向额度与核销记录。

**认证:** 管理员

---

## 用户接口 - 密钥管理

### GET /api/user/keys

获取当前用户的 API 密钥列表。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**响应 (200):**
```json
{
  "data": [
    {
      "id": 1,
      "key": "sk-gw-abc0...xyz9",
      "name": "my-key",
      "used_tokens": 1234,
      "used_requests": 56,
      "enabled": 1,
      "created_at": "2026-05-08 00:00:00",
      "last_used_at": "2026-05-10 12:34:56"
    }
  ]
}
```

### POST /api/user/keys

创建新的 API 密钥。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**请求体:**
```json
{
  "name": "生产环境密钥"
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| name | string | 否 | "" | 备注名，最长 64 字符 |
| enabled | bool | 否 | true | 是否启用 |

### PUT /api/user/keys/:id

更新密钥备注或启用状态。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**请求体:**
```json
{
  "name": "改名后的密钥",
  "enabled": false
}
```

### DELETE /api/user/keys/:id

删除密钥（软删除）。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**响应 (200):**
```json
{ "ok": true, "message": "密钥删除成功。" }
```

---

## 用户接口 - DSH 接入

为 DeepSeek Harness（DSH）插件 `dsh-cic` 提供授权与密钥投递。全程是 OAuth 授权码模式，明文密钥不经过浏览器：

1. DSH 插件在本机 `127.0.0.1` 起回调服务器，在系统浏览器打开 `/dsh/authorize?port={端口}&session={会话标识}`
2. 用户确认后，服务端新建一枚专用密钥（名称固定为 `dsh`）与一次性兑换码，303 跳到 GET `/dsh/authorize/success`，成功页展示这 8 位兑换码；刷新成功页只是重拉 GET，不会重复建密钥
3. 成功页提供「前往本机自动接入」链接（新标签页打开 `http://127.0.0.1:{端口}/callback?code={兑换码}&session={会话标识}`）；自动接入连不上时，用户可复制页面上的兑换码，粘贴到 DSH 卡片完成兑换
4. DSH 从 `code` 取兑换码，自己调 `POST /api/user/dsh/redeem` 换取明文密钥，写入本地凭据

服务端**不**主动向本机端口投递明文密钥：插件的回调服务器只接受 `GET /callback` 与 `GET /health`，多一条直投路径只会让投递失败连累已建好的密钥。

密钥一律新建，不复用用户已有密钥，便于在密钥列表里单独识别与吊销。每次授权都会新增一枚，最多 50 枚（与密钥上限一致）。

### POST /api/user/dsh/enroll

创建一次授权会话，返回兑换码（不返回明文密钥）。供不经过授权页的调用方使用，下发路径需自行完成兑换。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**请求体:**
```json
{
  "callback_url": "http://127.0.0.1:34567/callback",
  "client_id": "dsh-session-abc"
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|:---|:---|:---|:---|:---|
| callback_url | string \| null | 否 | null | 投递目标，最长 512；仅记录 |
| client_id | string \| null | 否 | null | 调用方会话标识，最长 128，落库为 `dsh_enrollments.client_id` |

**响应 (201):**
```json
{
  "message": "兑换码已生成，请在 DSH 里粘贴兑换码完成接入。",
  "data": {
    "code": "ABCD2345",
    "expires_at": "2026-01-01T00:05:00.000Z",
    "key_masked": "sk-gw-abcd...1234"
  }
}
```

**错误:**

| 状态码 | 说明 |
|:---|:---|
| 400 | 参数不正确；密钥数量已达上限（50）；待兑换授权码过多（同一用户最多 5 个未兑换） |
| 413 | 请求体过大 |

### POST /api/user/dsh/redeem

用兑换码换取明文网关密钥。兑换码一次性，有效期 5 分钟。

**认证:** 无需认证（兑换码本身即凭据）。可选携带登录态：带了就要求兑换码属于该用户，不带则只认兑换码。

**限流:** 按客户端 IP，60 秒滑动窗口 10 次

**请求体:**
```json
{ "code": "ABCD2345" }
```

**响应 (200):**
```json
{ "key": "sk-gw-...", "key_id": 12 }
```

**错误:**
```json
{ "error": { "message": "兑换码已被使用", "type": "invalid_request_error", "param": "None", "code": "400" } }
```

| 状态码 | 说明 |
|:---|:---|
| 400 | 兑换码不存在 / 已被使用 / 已过期 / 不属于当前账号 / 密钥不可用 |
| 429 | 兑换请求过于频繁，带 `retry-after` |
| 500 | 内部错误，`error.message` 为中文提示 |

> 这里的响应刻意没有 `{ message, data }` 信封：`dsh-cic` 的 `gatewayJson` 读的是 `body.key`，错误读的是 `body.error.message`。改形状前先看插件实现。兑换采用先原子占位（`status` 由 `pending` 改为 `redeemed`）再取密钥的方式，并发请求只有一个能拿到明文密钥。

### POST /api/user/dsh/authorize-confirm

`/dsh/authorize` 确认按钮的提交目标：建密钥、发兑换码，然后 303 到 GET `/dsh/authorize/success` 展示这 8 位兑换码。采用 POST-Redirect-GET，刷新成功页不会重复建密钥。

**认证:** 用户（仅限 web 登录，不接受 API Key）；必须同源，`GET` 返回 405

access token 过期但 refresh token 仍有效时按已登录处理（整页表单提交没有客户端 `authedFetch` 的「401 → 刷新 → 重试」）；两者都失效时不是返回 `401` JSON，而是 `303` 回 `/login?next=`（`next` 取自同源 `Referer` 的 `/dsh/authorize?...`，取不到时退回 `/dsh/authorize`），登录完成后回到同一张确认页

同源判定顺序：`Sec-Fetch-Site` 为 `same-origin` / `none` 直接放行，为其它值直接拒绝；缺失 `Sec-Fetch-Site`（非浏览器或老浏览器）时把 `Origin` 与设置里的 `public_base_url` 按完整 origin（协议 + 主机 + 端口）比对，不一致即拒绝、不回退，未配置或无法解析才退回 `Host` / `X-Forwarded-Host`；`Origin` 也缺失时不校验。

经 CDN / 反代且回源会改写 `Host` 的部署，建议配置 `public_base_url`，否则缺少 `Sec-Fetch-Site` 的客户端可能被误判为跨站；配置时协议与端口必须与对外实际访问完全一致，配成 `http://` 而实际用 `https://` 访问会被拒绝

**请求体:** `application/x-www-form-urlencoded`

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| port | string | 是 | 1-65535，DSH 本机监听端口 |
| session | string | 否 | 会话标识，仅允许 `A-Z a-z 0-9 . _ -`，长 1-128；落库为 `client_id` 并原样带到回调 URL。它要过表单编码、查询串编码与 HTML 转义三道手，字符集必须窄，否则值会在链路里漂移，插件比对自己发起的会话时会把合法回调当他人会话丢弃 |

**响应:**
- `303`：`Location: /dsh/authorize/success?code={code}`。跳转地址上只放兑换码，密钥掩码、有效期、回调端口与会话都由成功页按码回查 `dsh_enrollments`，不重复声明服务端已经记下的事实，也就不进浏览器历史和跨站 `Referer`
- `303`（未登录）：`Location: /login?next={授权页}`，见上
- `400`：参数无效（`port` 越界或 `session` 不符合上述字符集），或密钥/待兑换码已达上限
- `403`：来源不合法
- `503`：服务繁忙（如数据库连接池饱和），响应为 HTML 页面，带 `retry-after`
- `500`：内部错误，响应为 HTML 页面，不含内部错误详情

上述 `400` / `403` / `500` / `503` 的 HTML 错误页与登录页同一套观感（`lib/core/auth-page.ts`：主题色渐变底 + 玻璃卡片 + 等宽字标），明暗跟随 `prefers-color-scheme`。页脚给出的下一步按原因区分：参数或来源问题提示重新发起登录，服务繁忙提示稍后重试（此时没有创建任何密钥）。`503` 不再读取站点主题色——数据库已经饱和，不该为取一个颜色再打一次库。

`session` 由 DSH 自己比对：它会丢弃与自己发起的会话不匹配的回调，这是当前唯一能挡住「把授权链接转发给别人」的机制（插件侧尚无 PKCE）。

### GET /dsh/authorize（页面路由）

授权确认页。缺少或非法的 `port` 时渲染「参数无效」；未登录时 302 到 `/login?next=`（保留 `port` 与 `session`）。

与 `/login`、`/register`、`/oidc-bind` 共用同一套版式（`components/auth/auth-shell.tsx`）：主题色渐变底、玻璃卡片、等宽字标，只是副标题与卡片内容不同。这样 DSH 授权这条链路上的每一页（登录 → 确认 → 成功页 → 本机回调）观感一致。

### GET /dsh/authorize/success（页面路由）

授权成功页，由 `/api/user/dsh/authorize-confirm` 303 跳转而来，只接受 `code` 一个参数。

页面按 `code` 回查 `dsh_enrollments`，要求记录仍是 `pending`、未过期且对应密钥仍可用；任一条不满足都 302 回 `/dsh/authorize`，避免用一串手写参数渲染出「授权成功」的假页面。展示内容全部取自库：兑换码、「复制」按钮、密钥掩码（首 10 位 + 尾 4 位）、有效期（上海时区，5 分钟），以及「前往本机自动接入」链接。

回调地址由落库的 `callback_url` 重新拼装，只按原串校验 `http://127.0.0.1:{1-65535}/callback` 前缀，`code` 与 `session` 由服务端自己编码拼入，不解析外部传入的 URL，也就不存在解析与序列化之间的偏差。`target="_blank"` + `rel="noopener noreferrer"` 保证本页保留，回调失败时用户仍可复制页面上的码贴到 DSH 卡片完成接入。明文密钥不出现。

此页不做任何写操作，刷新安全；兑换码被使用或过期后本页自动回到 `/dsh/authorize`。

### 过期清理

`dsh_enrollments` 中超过 `expires_at` 仍为 `pending` 的记录会被标记为 `expired`；`expired`/`redeemed`/`revoked` 且过期超过 24 小时的记录被物理删除。清理任务随数据库一起启动（`startDshEnrollmentReaper`，启动 1 分钟后首跑，之后每 10 分钟一次），与 OIDC 用户组过期任务同一套做法。

---

## 用户接口 - 配额查询

### GET /api/user/quota

获取当前用户的配额和速率限制信息（已解析用户级与用户组级继承后的生效值）。

**认证:** 用户

**响应 (200):**
```json
{
  "total": {
    "quota_requests": 10000,
    "quota_tokens": 50000000,
    "used_requests": 123,
    "used_tokens": 456789,
    "remaining_requests": 9877,
    "remaining_tokens": 49543211
  },
  "periods": [
    {
      "id": "c1",
      "period_seconds": 86400,
      "period_label": "每日",
      "quota_tokens": 5000000,
      "quota_requests": 1000,
      "used_tokens": 123456,
      "used_requests": 50,
      "remaining_tokens": 4876544,
      "remaining_requests": 950,
      "reset_at": "2026-06-01T00:00:00.000Z"
    }
  ],
  "rate": {
    "rpm": 200,
    "qps": 50,
    "tpm": 1000000
  }
}
```

> `null` 表示不限制。速率限制 `-1` 表示不限制。
>
> `periods` 为多档重置周期的当前状态，字段含义见「多档重置周期」一节；未配置周期时为空数组。
>
> 组级周期档按**每用户独立计数**生效：用户自己没配置周期档时，`periods` 展示继承自所属用户组的档位，且这些档位**真正参与判定**（额度按每个用户各自计算，与组 `quota_tokens` 等既有字段口径一致）。用户自行配置了同秒数的档位时以用户的为准（覆盖组档），组里其余档位继续继承。
>
> 继承档的运行时计数与用户自有档**分开存储**（用户自有档在 `period_cycles`，继承档在 `group_period_cycles`），因此管理员随时收紧、放宽、新增或删除组上的周期档都会**立即对该组所有用户生效**，不会因为曾经计费过而被固化成用户自有档。用户组因此不需要运行时计数器。
>
> 某个秒数被用户自有档接管后，该秒数在 `group_period_cycles` 里的历史计数不再生效，也不会出现在任何读取路径中：读档位时会按当前生效的秒数过滤一次，下一次计费也会随生效继承档一起把它丢弃；管理员提交该用户的周期档时，则会顺手清掉组里已经删除、不再有定义的秒数。因此组档之后再扩到别的秒数时，`periods` 不会出现「额度不限制、用量却还挂着」的组合。
>
> 精简版 `periods` 始终为 `[]`。

### GET /api/user/model-quotas

获取当前用户有权访问的所有模型列表，包含配额信息和计费倍率。先前仅返回 `independent` 和 `bypass_group` 的模型，现已扩展为返回所有权限内模型；同时回传所属渠道的配额模式，便于客户端判断用户限额是否被渠道侧跳过。

模型的 `quota_mode` 与所属渠道的 `channel_quota_mode` 共同决定用户限额是否生效：任一级为 `bypass_group` / `independent` 时，该组合跳过用户配额与速率限制。`channel_quota_mode` 只回传模式，不回传渠道配额用量；模型自身的 `quota_*`、`used_*`、`remaining_*`、`periods` 仍仅在模型为 `independent` / `dual` 时返回。

**认证:** 用户

**响应 (200):**
```json
{
  "data": [
    {
      "alias": "gpt-4",
      "real_model": "gpt-4-turbo",
      "channel_id": 1,
      "channel_name": "OpenAI 主渠道",
      "quota_mode": "independent",
      "channel_quota_mode": "dual",
      "token_multiplier": 1.5,
      "request_multiplier": 1,
      "effective_token_multiplier": 0.75,
      "effective_request_multiplier": 1,
      "multiplier_schedule_applied": true,
      "quota_requests": 1000,
      "quota_tokens": 500000,
      "used_requests": 150,
      "used_tokens": 75000,
      "remaining_requests": 850,
      "remaining_tokens": 425000,
      "periods": [
        {
          "id": "c1",
          "period_seconds": 3600,
          "period_label": "每小时",
          "quota_tokens": 50000,
          "quota_requests": 100,
          "used_tokens": 12000,
          "used_requests": 30,
          "remaining_tokens": 38000,
          "remaining_requests": 70,
          "reset_at": "2026-06-01T00:00:00.000Z"
        }
      ]
    },
    {
      "alias": "claude-3",
      "real_model": "claude-3-opus",
      "channel_id": 2,
      "channel_name": "Anthropic 官方",
      "quota_mode": "bypass_group",
      "token_multiplier": 1,
      "request_multiplier": 1,
      "effective_token_multiplier": 1,
      "effective_request_multiplier": 1,
      "multiplier_schedule_applied": false,
      "quota_requests": null,
      "quota_tokens": null,
      "used_requests": null,
      "used_tokens": null,
      "remaining_requests": null,
      "remaining_tokens": null,
      "periods": []
    },
    {
      "alias": "gpt-3",
      "real_model": "gpt-3.5-turbo",
      "channel_id": 1,
      "channel_name": "OpenAI 主渠道",
      "quota_mode": "follow_group",
      "token_multiplier": 1,
      "request_multiplier": 1,
      "quota_requests": null,
      "quota_tokens": null,
      "used_requests": null,
      "used_tokens": null,
      "remaining_requests": null,
      "remaining_tokens": null,
      "periods": []
    }
  ]
}
```

> `multiplier_schedules` / `channel_multiplier_schedules` 是该记录两层分时档的原始数组（时间为 UTC），前端按浏览者时区换算后展示具体时段与倍率，不需要另外请求。
>
> 返回当前用户有权访问的所有模型。`channel_id` 为模型所属渠道 ID，`channel_name` 为渠道名称。`follow_group` 模型的配额字段均为 `null`（受用户组配额约束）；`bypass_group` 模型的配额字段均为 `null`（不受配额限制）；`independent` 模型使用自身的配额额度；`dual` 模型同时受用户组配额与模型自身配额约束，配额字段同 `independent` 返回模型自身配额额度。`token_multiplier` 和 `request_multiplier` 表示模型的基础扣量倍率，`effective_*` 为按分时倍率解析后当前时刻实际生效的倍率，`multiplier_schedule_applied` 表示当前是否命中某个分时档位（见「分时倍率」一节），只反映此刻的命中状态，不用于决定「分时」标签是否显示。
>
> `quota_requests` / `quota_tokens` / `used_*` / `remaining_*` 为模型的**总请求/总 Token 配额**及其累计用量；`periods` 为多档重置周期的当前状态，仅 `independent` / `dual` 模型返回实际档位，其余模式返回 `[]`。
>
> 精简版 `periods` 恒为 `[]`，`effective_*` 等于基础倍率。

---


## 用户接口 - 兑换码

> 兑换码功能为完整版专属（`redeemCode`），且受系统设置 `runtime_features.redeemCode` 运行时开关控制，关闭时接口返回 404。用户兑换后获得「定向额度」，仅当请求命中所限定的渠道与模型时才从该额度扣减，不占用账户全局配额。兑换码明确限定的渠道/模型同时作为用户访问授权来源（兑换即授权），额度失效后授权自动回收；未限定部分保持用户原有权限。
>
> 管理员可给兑换码配置**限定用户组**（`allowed_group_ids`）：仅列表内用户组的成员可兑换该码，额度券与重置券同样受限；不限定时任何登录用户可兑换。兑换时在兑换码启用、未过期、未达次数上限之后立即校验用户组，不属于限定组的用户返回 400 `该兑换码仅限指定用户组兑换`，且不消耗兑换次数。兑换码归一化容错**仅在网页端生效**（兑换页输入与 `?code=` 预填）：去除首尾及内部空白、转大写、12 位无连字符的裸码自动补全为 `XXXX-XXXX-XXXX`；直接调用 API 时服务端只做 trim 与转大写，不补连字符，请传入标准形。
>
> 扫码直达：兑换券二维码指向 `https://ai.ecustcic.com/r/<CODE>`，公开路由 `GET /r/{code}` 未登录时跳转 `/login?next=/r/{code}`（登录后原路返回），已登录时转发 `/dashboard/redeem?code={code}`；兑换页读取 `?code=` 自动预填并兑换一次，完成后移除该参数（刷新不重复兑换）。

### POST /api/user/redeem

兑换兑换码，为当前用户创建一条定向额度。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**限流:** 按 IP 维度限流（在鉴权之前生效，未登录请求同样计数）：60 秒滑动窗口内每 IP 最多 10 次，第 11 次起返回 429 并携带 `retry-after` 响应头（剩余等待秒数）。仅限本接口的 POST 方法。客户端 IP 取自 `eo-client-ip` / `x-forwarded-for` / `x-real-ip` 请求头（依次优先，取第一个值）；**部署前提**：必须在反向代理层覆写这些头（而非透传客户端自带值），否则攻击者可伪造头绕过限流。限流状态存于进程内存，键数有 10000 上界（超出按最旧淘汰），多实例部署时各实例独立计数。

**请求体:**

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| code | string | 是 | 兑换码 |

**响应 (201):**

额度券（`kind=quota`）：
```json
{
  "message": "兑换成功。",
  "data": {
    "id": 1,
    "code_id": 1,
    "user_id": 1,
    "kind": "quota",
    "token_quota": 1000000,
    "request_quota": null,
    "used_tokens": 0,
    "used_requests": 0,
    "allowed_channel_ids": [1],
    "allowed_model_aliases": ["gpt-4o"],
    "expires_at": null,
    "created_at": "2026-01-01 00:00:00",
    "remaining_tokens": 1000000,
    "remaining_requests": null,
    "periods": [
      {
        "id": "c1",
        "period_seconds": 86400,
        "period_label": "每日",
        "quota_tokens": 100000,
        "quota_requests": null,
        "used_tokens": 0,
        "used_requests": 0,
        "remaining_tokens": 100000,
        "remaining_requests": null,
        "reset_at": null
      }
    ],
    "active": true,
    "inactive_reason": null
  }
}
```

重置券（`kind=reset`）不发放额度，因此不返回额度字段，只回执重置结果：
```json
{
  "message": "周期用量已重置。",
  "data": { "kind": "reset", "reset": true }
}
```

重置券的效果是把核销者自己的多档周期用量清零，使各档位重新起算：用户自有档位（`period_cycles`）与继承自用户组的档位计数（`group_period_cycles`）都被归零，档位定义与周期长度保持不变，因此不影响组的继承关系。它不产生 `redeem_balances` 记录，也不影响用户的总请求/总 Token 配额。

**错误响应:**

- 400（业务失败，中文提示）：`兑换码不存在`、`该兑换码已停用`、`该兑换码使用次数已达上限`、`该兑换码已过期`、`您已兑换过该兑换码`、`该兑换码仅限指定用户组兑换`（用户不在兑换码的 `allowed_group_ids` 限定组内，此时**不消耗**兑换次数）、`该兑换码已失效或使用次数已达上限`（并发抢占时兑换码刚好失效或次数耗尽）、`兑换请求过于繁忙，请稍后重试`（与并发兑换或管理员操作撞上行锁冲突，可在退避后重试）、`请求参数不正确` 等
- 429（触发限流）：响应头含 `retry-after`（剩余等待秒数）
- 503（数据库繁忙）：连接池排队已满或等待连接超时，统一返回 `服务繁忙，请稍后重试`，响应头含 `retry-after`；此时兑换未生效，可稍后重试
```json
{
  "error": {
    "message": "兑换请求过于频繁，请稍后再试",
    "type": "rate_limit_error",
    "param": "None",
    "code": "429"
  }
}
```

### GET /api/user/redeem

获取当前用户的定向额度列表与兑换记录。

**认证:** 用户（仅限 web 登录，不接受 API Key）

**响应 (200):**
```json
{
  "data": [
    {
      "id": 1,
      "code_id": 1,
      "user_id": 1,
      "token_quota": 1000000,
      "request_quota": null,
      "used_tokens": 0,
      "used_requests": 0,
      "allowed_channel_ids": [1],
      "allowed_model_aliases": ["gpt-4o"],
      "expires_at": null,
      "created_at": "2026-01-01 00:00:00",
      "remaining_tokens": 1000000,
      "remaining_requests": null,
      "periods": [
        {
          "id": "c1",
          "period_seconds": 86400,
          "period_label": "每日",
          "quota_tokens": 100000,
          "quota_requests": null,
          "used_tokens": 0,
          "used_requests": 0,
          "remaining_tokens": 100000,
          "remaining_requests": null,
          "reset_at": null
        }
      ],
      "active": true,
      "inactive_reason": null
    }
  ],
  "redemptions": [
    { "id": 1, "code_id": 1, "redeemed_at": "...", "code": "XXXX-XXXX-XXXX", "token_quota": 1000000, "request_quota": null, "period_cycles": "[...]" }
  ]
}
```

`active` 与 `inactive_reason` 由服务端按授权、计费侧同一口径计算（兑换码启用、未过期、总额度与所有周期额度均未耗尽），失效原因取值：`来源兑换码缺失`、`兑换码已停用`、`有效期数据异常`、`已过期`、`Token 额度已用尽`、`请求额度已用尽`，以及周期档耗尽时的 `每日 Token 额度已用尽` 等按档位描述的文案。

### GET /r/{code}（页面路由）

兑换券扫码直达入口，公开访问（无需认证），始终以 307 重定向响应，不渲染页面、不调用兑换接口、不校验兑换码是否存在（避免未登录探测枚举）。

**重定向规则:**

| 条件 | 目标 |
|:---|:---|
| 已登录 | `/dashboard/redeem?code={code}`（code 经 URL 编码；兑换页自动预填并兑换一次） |
| 未登录 | `/login?next=/r/{code}`（登录成功后原路返回本路由，此时已登录再转兑换页） |
| `code` 为纯空白（URL 编码可达，如 `/r/%20`）或长度 > 64 | `/dashboard/redeem`（无参数） |

> `code` 仅做 trim，不做大小写与连字符归一化；归一化由兑换页统一处理（去空白、转大写、12 位裸码补连字符）。该路由属完整版兑换码功能，功能关闭时跳转目标不受影响（登录后兑换接口按开关返回 404）。

---

## 仪表盘接口 - 日志查询

### GET /api/dashboard/logs

查询请求日志，支持多维筛选。管理员可查看所有用户，普通用户仅查看自己的日志。

**认证:** 用户

**查询参数:**

| 参数 | 类型 | 说明 |
|:---|:---|:---|
| limit | 1-200 | 每页数量（默认 50） |
| offset | int | 偏移量（默认 0） |
| user | string | 按用户名搜索（仅管理员） |
| model | string | 按模型别名或真实模型搜索 |
| channel | string | 按渠道名搜索（仅管理员） |
| key | string | 按密钥搜索：完整 key 精确匹配；`sk-gw-abcd...wxyz` / `abcdwxyz` 按前 4 + 后 4 指纹匹配；4 位 hex 匹配前缀或后缀；其他内容按密钥备注模糊匹配 |
| ip | string | 按客户端 IP 搜索 |
| start_date | YYYY-MM-DD | 开始日期 |
| end_date | YYYY-MM-DD | 结束日期 |
| status | success / failed / rate_limited | 按请求状态筛选：success 仅成功请求，failed 仅失败请求（不含 429），rate_limited 仅限流请求 |

**响应 (200):**
```json
{
  "summary": {
    "total_requests": 100,
    "failed_requests": 5,
    "rate_limited_requests": 2,
    "total_tokens": 123456,
    "cache_read_tokens": 5000,
    "avg_latency_ms": 500,
    "avg_first_token_latency_ms": 200,
    "avg_output_tps": 50.5
  },
  "data": [
    {
      "id": 1,
      "username": "admin",
      "channel_name": "openai-main",
      "key_id": 7,
      "key_name": "生产环境",
      "key_masked": "sk-gw-abcd...wxyz",
      "model_alias": "gpt-4",
      "real_model": "gpt-4-turbo",
      "stream": 1,
      "status_code": 200,
      "prompt_tokens": 100,
      "completion_tokens": 50,
      "total_tokens": 150,
      "token_source": "usage",
      "metadata": {
        "token_usage": {
          "remote": {
            "prompt_tokens": 100,
            "completion_tokens": 50,
            "text_tokens": 38,
            "reasoning_tokens": 12,
            "total_tokens": 150,
            "cache": { "read_tokens": 32, "creation_tokens": 0, "miss_tokens": 68 }
          },
          "local": { "prompt_tokens": 98, "completion_tokens": 37, "reasoning_tokens": 12, "total_tokens": 147 }
        }
      },
      "latency_ms": 1234,
      "first_token_latency_ms": 300,
      "output_tps": 45.5,
      "route_attempts": 1,
      "attempted_channels": "openai-main",
      "skipped_channels": null,
      "error_message": null,
      "client_ip": "1.2.3.4",
      "user_agent": "OpenAI/JS 6.39.0",
      "created_at": "2026-05-08 12:00:00"
    }
  ],
  "paging": { "limit": 50, "offset": 0, "total": 100 }
}
```

> `prompt_tokens`、`completion_tokens`、`total_tokens` 为实际用于扣量和汇总的 Token 用量：优先采用远端 usage，远端缺失时回退本地统计。日志中的 `completion_tokens` 表示可见输出 Token，不包含单独识别出的思考 Token；如果上游没有返回可见文本 Token 明细，但流式内容中包含思考文本，会用本地对可见文本的统计作为响应 Token。`total_tokens` 仍包含思考消耗。`metadata.token_usage.remote` 记录上游返回的 usage 原始 Token 数，其中 `text_tokens` 表示上游明细中明确返回的可见文本 Token，`reasoning_tokens` 表示上游明确返回的思考 Token，`cache` 记录上游返回的缓存命中/读取、缓存创建/写入、缓存未命中 Token。`metadata.token_usage.local` 记录本地分词统计结果。`output_tps` 使用可见输出 Token 与思考 Token 共同计算输出速度。`token_source` 表示本次采用来源：`usage` 为上游响应返回的 usage 字段，`local` 为本地 GPT 分词器兜底统计，`estimated` 为请求失败时的预估值。`user_agent` 记录客户端请求携带的 User-Agent，最长保留 500 字符。`route_attempts` 与 `attempted_channels` 只统计真正打到上游的渠道，`skipped_channels` 记录因预检（渠道配额、并发、熔断、用户配额、模型配额）被跳过的渠道。普通用户不会看到 `username`、`channel_name`、`route_attempts`、`attempted_channels`、`skipped_channels` 字段。

---

## 仪表盘接口 - 统计概览

### GET /api/dashboard/summary

获取仪表盘统计数据。普通用户首页概览的数据范围由 `overview_global` 控制：开启时为站点级全局全貌，关闭时仅展示当前用户自己的统计；管理员始终看全局。仅密钥数量为当前用户可管理数量。Top 用户是否可见由 `top_users_visible` 控制。

**认证:** 用户

**查询参数:**

| 参数 | 类型 | 说明 |
|:---|:---|:---|
| tz | int | 浏览器相对 UTC 的偏移（分钟），用于 `hourly_tokens` 按访问者时区分桶。取 `-new Date().getTimezoneOffset()`（上海为 480，UTC-5 纽约为 -300）；未传或非法按 UTC（0）处理 |

**响应 (200):**
```json
{
  "data": {
    "total_requests": 10000,
    "total_tokens": 5000000,
    "failed_requests": 50,
    "total_keys": 5,
    "active_users": 20,
    "avg_latency_ms": 500,
    "avg_output_tps": 45.5,
    "retry_requests": 10,
    "rate_limited_requests": 3,
    "success_rate": 99.5,
    "estimated_peak_concurrency": 10,
    "estimated_avg_concurrency": 3,
    "top_users_visible": 1,
    "overview_global": 1,
    "hourly_tokens": [
      { "hour": "2026-05-08T00:00:00", "tokens": 1234 }
    ],
    "top_models": [
      { "model_name": "gpt-4", "request_count": 500, "total_tokens": 100000 }
    ],
    "top_channels": [
      { "channel_name": "openai-main", "request_count": 500, "total_tokens": 100000 }
    ],
    "top_users": [
      { "user_id": 1, "username": "alice", "request_count": 500, "failed_requests": 3, "total_tokens": 100000, "avg_latency_ms": 420 }
    ]
  }
}
```

| 字段 | 说明 |
|:---|:---|
| total_requests | 总请求数 |
| total_tokens | 总 Token 消耗 |
| failed_requests | 失败请求数（不含 429 限流） |
| rate_limited_requests | 限流请求数 |
| total_keys | 密钥数量（当前用户可管理，普通用户只看自己的密钥） |
| active_users | 活跃用户数（站点级，所有角色一致）。窗口随日志保留天数变化：未设置保留天数时为累计去重用户，设置后仅统计保留窗口内的去重用户 |
| avg_latency_ms | 平均响应延迟。窗口同上：未设置保留天数时为全部请求均值，设置后为保留窗口内均值 |
| avg_output_tps | 平均输出速度（token/s）。窗口同上 |
| success_rate | 成功率（百分比） |
| log_retention_days | 当前日志保留天数（0 表示不删除）。前端据此把“活跃用户 / 平均延迟 / 平均输出速度 / 近 N 天失败请求”的文案窗口动态显示为保留天数或 30 天 |
| top_users_visible | 是否允许普通用户查看 Top 用户排行（1 允许 / 0 不允许）；管理员始终可见。普通用户且此项为 0 时，`top_users` 返回空数组 |
| overview_global | 控制普通用户概览范围（1 全局 / 0 仅自己）；管理员始终为全局。普通用户且此项为 0 时，概览统计按当前用户隔离 |
| hourly_tokens | 最近 24 小时 Token 趋势（按 `tz` 参数指定的访问者时区分桶，`hour` 为该时区的整点桶名 `YYYY-MM-DDTHH:00:00`） |
| top_models | Top 5 模型（按 Token 消耗，仅统计成功请求 `status_code < 400`）。`model_name` 为请求实际生效的模型名：请求别名与实际上游名的配对在 `models` 表中存在过、且日志发生在该模型有效期内（模型未删除，或日志时间早于模型删除时间）时按请求别名显示；否则（请求的模型不存在、被自动替补或通配符转发、或模型删除后仍被请求而转发）归并到实际使用的模型（按其上游真实名在当前 `models` 表中的别名显示，找不到时显示上游真实名），不单独显示不存在的请求模型名 |
| top_channels | Top 5 渠道（按 Token 消耗） |
| top_users | Top 5 用户（按 Token 消耗，含 user_id / username / request_count / failed_requests / total_tokens / avg_latency_ms） |

---

## 仪表盘接口 - 用户资料

### GET /api/dashboard/profile

获取当前用户资料（含生效的限制配置）。

**认证:** 用户

**响应字段（`user`）**

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| rpm / qps / tpm | int | 生效的速率限制，-1 表示不限 |
| quota_tokens / quota_requests | int/null | 生效的总额度，null 表示不限 |
| period_cycles | string/null | 用户自有的周期档原始 JSON |
| periods | array | 生效的多档周期，含自有档与**继承自用户组的档位**（完整版；精简版恒为 `[]`） |

`periods` 的每项与 `GET /api/user/quota` 同构（见「多档重置周期」一节），字段为 `id`、`period_seconds`、`period_label`、`quota_tokens`、`quota_requests`、`used_tokens`、`used_requests`、`remaining_tokens`、`remaining_requests`、`reset_at`。读取时会按档懒重置窗口，因此 `used_*` / `remaining_*` 为当前窗口内的值，`reset_at` 已规范化为 ISO 时间。与 `GET /api/user/quota`、管理端列表/详情一样走 `resolveEffectivePeriods`：包含继承档与「未配置」占位档，因此同一份配置在两个接口里的 `periods` 形状一致。

> 侧边栏按 `periods` 展示周期额度；`period_cycles` 为「定义 + 运行时状态」的合并存储，实际生效额度以 `periods` 为准。

### PUT /api/dashboard/profile/password

修改密码（等同于 `/api/auth/change-password`）。仅在密码登录开启时可用；仅 OIDC 登录时返回 400。

**认证:** 用户

**请求体:**
```json
{
  "current_password": "旧密码",
  "new_password": "新密码，8-72 字节"
}
```

**响应 (200):**
```json
{ "ok": true, "message": "密码修改成功，其他已登录会话需要重新登录。" }
```

> 复用登录限流：每个 IP + 用户名组合每分钟最多 5 次尝试，超出返回 429。该计数器与登录接口共用，因此同一分钟内登录失败次数也会计入。
> 改密成功后该用户此前签发的全部令牌立即失效。

### GET /api/dashboard/personal-settings

获取当前用户的网关行为个人偏好（模型替补、图片自动路由、限额自动路由），同时返回各功能的全局默认开关，供前端展示「继承全局」态来源。

**认证:** 用户

**响应示例:**
```json
{
  "preferences": {
    "model_fallback": -1,
    "vision_fallback": -1,
    "quota_fallback": -1
  },
  "defaults": {
    "model_fallback": false,
    "vision_fallback": false,
    "quota_fallback": false
  }
}
```

> `preferences` 各字段为三态：`-1` 继承全局（默认）、`0` 强制关闭、`1` 强制开启；`defaults` 各字段为布尔值，表示当前全局开关状态。

### PUT /api/dashboard/personal-settings

更新当前用户的网关行为个人偏好，可只传需要变更的字段。

**认证:** 用户

**请求体:**
```json
{
  "model_fallback": -1,
  "vision_fallback": 1,
  "quota_fallback": 0
}
```

> 每个字段取值 `-1`（继承全局）/ `0`（强制关闭）/ `1`（强制开启），均为可选。成功时响应 `{ "message": "个人设置已保存。" }`；未传任何字段时响应 `{ "message": "个人设置未变更。" }`。

---

## 仪表盘接口 - 可用模型

### GET /api/dashboard/available-models

获取当前用户可访问的模型列表；若所属用户组设置了渠道白名单，只返回该用户实际可命中渠道上的模型。

**认证:** 用户

**响应 (200):**
```json
{
  "object": "list",
  "brand_groups": [
    { "label": "深度求索", "pattern": "deepseek*" },
    { "label": "月之暗面", "pattern": "kimi*" }
  ],
  "data": [
    {
      "id": "gpt-4",
      "object": "model",
      "supports_vision": true,
      "supported_protocols": ["chat_completions", "responses"],
      "token_multiplier": 1,
      "request_multiplier": 1,
      "token_multiplier_min": 1,
      "token_multiplier_max": 2,
      "request_multiplier_min": 1,
      "request_multiplier_max": 1,
      "effective_token_multiplier_min": 1,
      "effective_token_multiplier_max": 2,
      "effective_request_multiplier_min": 1,
      "effective_request_multiplier_max": 1,
      "multiplier_schedule_applied": true,
      "token_multiplier_from_model_schedule": true,
      "request_multiplier_from_model_schedule": false,
      "token_multiplier_scheduled": true,
      "request_multiplier_scheduled": false,
      "max_effective_weight": 4,
      "weight_min": 1,
      "weight_max": 2,
      "effective_weight_min": 2,
      "effective_weight_max": 4,
      "channels": [
        { "channel_id": 1, "channel_name": "openai-official", "token_multiplier": 2, "request_multiplier": 1, "effective_token_multiplier": 1, "effective_request_multiplier": 1, "multiplier_schedule_applied": true, "token_multiplier_from_model_schedule": true, "request_multiplier_from_model_schedule": false, "token_multiplier_scheduled": true, "request_multiplier_scheduled": false, "weight": 2, "effective_weight": 4 },
        { "channel_id": 2, "channel_name": "openai-mirror", "token_multiplier": 1, "request_multiplier": 1, "effective_token_multiplier": 1, "effective_request_multiplier": 1, "multiplier_schedule_applied": false, "token_multiplier_from_model_schedule": false, "request_multiplier_from_model_schedule": false, "token_multiplier_scheduled": false, "request_multiplier_scheduled": false, "weight": 1, "effective_weight": 2 }
      ]
    },
    { "id": "claude-3", "object": "model", "supports_vision": false, "supported_protocols": ["anthropic_messages", "chat_completions"], "token_multiplier": 1.5, "request_multiplier": 1, "token_multiplier_min": 1.5, "token_multiplier_max": 1.5, "request_multiplier_min": 1, "request_multiplier_max": 1, "max_effective_weight": 1, "weight_min": 1, "weight_max": 1, "effective_weight_min": 1, "effective_weight_max": 1, "channels": [{ "channel_id": 3, "channel_name": "anthropic-main", "token_multiplier": 1.5, "request_multiplier": 1, "weight": 1, "effective_weight": 1 }] }
  ]
}
```

> `effective_token_multiplier_*` / `effective_request_multiplier_*` 为**当前时刻实际生效**的倍率范围（已按分时倍率覆盖，口径与计费一致），`multiplier_schedule_applied` 表示当前是否命中分时档位；`channels[]` 里的 `effective_*` 为单个渠道的生效倍率。分时倍率见「分时倍率」一节。

> `token_multiplier_from_model_schedule` / `request_multiplier_from_model_schedule` 表示该维度的生效倍率是否**有渠道**由**模型级**分时档决定：为 `false` 时表示全部渠道都由渠道级分时档或基础倍率给出。聚合值为真只代表「至少一个渠道命中模型档」，多渠道时可能是部分命中。`channels[]` 里为单个渠道各自的来源。

> `token_multiplier_scheduled` / `request_multiplier_scheduled` 表示该维度**是否命中分时档**（不分层级）：顶层为「至少一个渠道命中」，`channels[]` 里为单个渠道各自的命中情况。它与 `*_from_model_schedule` 组合才能区分三种情况：两者都真为模型档覆盖，前者真后者假为渠道档覆盖，两者都假则该维度的值就是基础倍率。管理端用它说明「此刻是否在分时时段内」；列表上的「分时」标签只看是否配置了档位（`multiplier_schedules` / `channel_multiplier_schedules` 非空），与这两个字段无关。

> `token_multiplier` 和 `request_multiplier` 为**基础**计费倍率（取所有渠道中的最低值，不含分时覆盖），实际扣量 = 使用量 × 生效倍率。`token_multiplier_min/max` 和 `request_multiplier_min/max` 为各渠道倍率范围。`weight_min/max` 为各渠道模型权重范围（模型权重为配置原始值，不做下限钳制；字段为 NULL 时按 1 处理），`effective_weight_min/max` 为各渠道有效权重范围（有效权重 = max(1, 模型权重) × max(1, 渠道权重)，计算时对权重取下限 1），`max_effective_weight` 为该模型所有渠道中的最大有效权重，列表按此降序排列。`channels` 包含各渠道的倍率（基础 + 生效）、模型权重（`weight`）与有效权重（`effective_weight`）明细，按有效权重降序排列。`supported_protocols` 为该模型各渠道所支持协议的并集，取值：`chat_completions` / `responses` / `anthropic_messages` / `embeddings` / `images` / `other`。`brand_groups` 为管理员在系统设置中配置的模型品牌分组规则，前端据此按模型 ID 前缀归组筛选。

### GET /api/dashboard/model-metrics

获取各模型近期的平均延迟、平均输出速度与多档成功率状态灯数据。三档成功率的统计时长由系统设置「模型成功率状态灯」分别配置（默认 1 小时、2 小时、3 小时），每档统计对应时长内 `status_code < 400` 的请求占比（分母排除 429）。

**认证:** 用户（非管理员仅返回其可访问模型）

**响应 (200):**
```json
{
  "data": {
    "gpt-4": {
      "avg_latency_ms": 820,
      "avg_output_tps": 64.2,
      "hourly": [
        { "hours": 3, "success_rate": 97.4, "request_count": 360 },
        { "hours": 2, "success_rate": 98.1, "request_count": 240 },
        { "hours": 1, "success_rate": 99.5, "request_count": 120 }
      ]
    }
  }
}
```

> `hourly` 按 `hours` 降序（从大到小）排列，对应模型列表卡片上从左到右的三盏状态灯（左起第一盏为最长时长）；`request_count` 为该时长内**排除 429 限流/访问拒绝**后的请求数，`success_rate` 为成功率（百分比，= `status_code < 400` 的请求数 / 排除 429 后的请求数），无有效请求时 `request_count` 为 0、状态灯显示「无数据」。

---

## 管理接口 - 公告管理

### GET /api/admin/announcements

获取全部公告列表（按置顶 + 发布时间倒序）。

**认证:** 管理员

> 精简版本接口返回 404。

**响应 (200):**
```json
{
  "message": "公告列表获取成功。",
  "data": [
    {
      "id": 1,
      "title": "系统升级通知",
      "content": "系统将于今晚 22:00 进行升级维护...",
      "pinned": 1,
      "created_at": "2025-06-17 22:00:00"
    }
  ]
}
```

### POST /api/admin/announcements

创建新公告。

**认证:** 管理员

> 精简版本接口返回 404。

**请求体:**
```json
{
  "title": "系统升级通知",
  "content": "系统将于今晚 22:00 进行升级维护...",
  "pinned": true
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| title | string | 公告标题（1-255 字符） |
| content | string | 公告内容，支持 Markdown（1-10000 字符） |
| pinned | boolean | 是否置顶（可选，默认 false） |
| notify_email | boolean | 是否同时邮件通知用户（可选，默认 false）；需先在「邮件通知」中启用并配置发件账号。发送在后台异步进行，接口不等待发送完成，结果通过完成通知邮件反馈给配置的管理员邮箱 |

**响应 (201):**
```json
{
  "message": "公告创建成功。",
  "data": {
    "id": 2,
    "title": "系统升级通知",
    "content": "系统将于今晚 22:00 进行升级维护...",
    "pinned": 1,
    "created_at": "2025-06-17 22:30:00"
  }
}
```

### PUT /api/admin/announcements/{id}

更新指定公告（支持部分更新）。

**认证:** 管理员

> 精简版本接口返回 404。

**请求体:**
```json
{
  "title": "更新后的标题",
  "content": "更新后的内容",
  "pinned": false
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| title | string | 公告标题（1-255 字符，可选） |
| content | string | 公告内容，支持 Markdown（1-10000 字符，可选） |
| pinned | boolean | 是否置顶（可选） |
| notify_email | boolean | 是否同时邮件通知用户（可选，默认 false）；仅当 `title`/`content` 实际更新时发送。发送在后台异步进行，接口不等待发送完成，结果通过完成通知邮件反馈给配置的管理员邮箱 |

**响应 (200):**
```json
{
  "message": "公告更新成功。",
  "data": {
    "id": 2,
    "title": "更新后的标题",
    "content": "更新后的内容",
    "pinned": 0,
    "created_at": "2025-06-17 22:30:00"
  }
}
```

### DELETE /api/admin/announcements/{id}

删除指定公告。

**认证:** 管理员

> 精简版本接口返回 404。

**响应 (200):**
```json
{
  "message": "公告删除成功。"
}
```

---

## 仪表盘接口 - 公告

### GET /api/dashboard/announcement

获取最新一条公告（用于登录后弹窗展示）。

**认证:** 用户

> 精简版本接口返回 404。

**响应 (200):**
```json
{
  "content": "系统将于今晚 22:00 进行升级维护...",
  "id": 2,
  "title": "系统升级通知"
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| content | string | 公告内容（Markdown 格式）；无公告时为空字符串 |
| id | number \| null | 公告 ID；无公告时为 null |
| title | string | 公告标题；无公告时为空字符串 |

### GET /api/dashboard/announcements

获取公告列表（按置顶 + 发布时间倒序，返回最近 N 条，N 由设置 `announcement_display_count` 控制）。

**认证:** 用户

> 精简版本接口返回 404。

**响应 (200):**
```json
{
  "message": "公告列表获取成功。",
  "data": [
    {
      "id": 2,
      "title": "系统升级通知",
      "content": "系统将于今晚 22:00 进行升级维护...",
      "pinned": 1,
      "created_at": "2025-06-17 22:30:00"
    }
  ]
}
```

---

## 仪表盘接口 - 接入指南通知

### GET /api/dashboard/access-guide-notice

获取接入指南页面顶部展示的自定义 Markdown 内容。

**认证:** 用户

> 精简版本接口返回 404。

**响应 (200):**
```json
{
  "content": "## 自动配置工具\n\n[Eric](https://github.com/ericzhang-debug) 提供了一个自动配置工具..."
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| content | string | 接入指南通知内容（Markdown 格式）；管理员在系统设置中配置，未配置时为空字符串 |

---

## 仪表盘接口 - 操练场

操练场让用户在浏览器里直接向网关发请求，验证模型路由、参数与协议是否可用。浏览器使用的是**该用户自己的** `sk-gw-*` 密钥，因此试跑与真实客户端调用走同一条鉴权、配额、限流与日志链路，试跑产生的 token 会真实计费并写入请求日志。

多轮对话会在后续请求中保留历史用户消息的文字与图片。每轮新附加的图片仅属于该轮用户消息。启用网关请求体大小限制时，历史附件与本轮内容合并后计入同一个请求的大小。

> 以下接口只接受 Web 会话认证（Cookie 或 `Authorization: Bearer <JWT>`），**不接受 API Key**，避免「用 key 换 key」把账号级能力扩出去。

> 精简版本接口返回 404。

### POST /api/user/playground/session

为操练场挑选一枚试跑密钥。服务端只挑选、不签发，密钥来自用户自己已有的可用密钥列表。

**认证:** Web 会话（用户）

**请求体:**
```json
{
  "preferred_key_id": 12,
  "busy_keys": ["sk-gw-aaa", "sk-gw-bbb"]
}
```

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| preferred_key_id | number \| null | 否 | 期望使用的密钥 ID；仍在可用列表且未被占用时优先返回它 |
| busy_keys | string[] | 否 | 正被其它试跑占用的密钥明文，最多 20 条；服务端会优先跳过它们。全部被占用时仍会退回一枚（首选优先），并发试跑共用同一枚密钥不会报错，只是日志里分不开 |

**响应 (200):**
```json
{
  "data": {
    "key": "sk-gw-0123456789abcdef0123456789abcdef0123",
    "key_id": 12,
    "name": "本地调试",
    "source": "standing"
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| key | string | 试跑用密钥明文 |
| key_id | number | 密钥 ID，后续请求可回填 `preferred_key_id` 保持同一枚密钥 |
| name | string | 密钥名称，可为空字符串 |
| source | string | `standing` 表示命中了首选密钥，`fallback` 表示改用列表中的其它密钥 |

**错误:** `400` 请求参数不正确；`413` 请求体过大；`409` 当前账号没有可用的 API Key。

---

### GET /api/user/playground/preflight

试跑前置检查：确认当前账号能命中至少一个可对话模型，并按浏览器实际的 User-Agent 判定是否放行。浏览器禁止脚本设置 User-Agent（`fetch` 会静默丢弃），操练场请求带的就是浏览器自己的 UA，所以判定条件与网关侧一致：先查全站规则，再把渠道层与模型层的规则叠加到每个候选渠道上，至少有一个渠道可走才算通过。

**认证:** Web 会话（用户）

**响应 (200):**
```json
{
  "data": {
    "model": "qwen3.5-plus",
    "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ..."
  },
  "error": null
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| data.model | string | 当前账号可访问的第一个模型别名 |
| data.user_agent | string | 服务端实际收到的 User-Agent，用于核对拦截规则的判定依据 |
| error | string \| null | 不可试跑的原因；非 null 时 `data` 为 `null`，HTTP 状态码仍为 200 |

`error` 取值包括：当前账号没有可访问的模型；浏览器 User-Agent 命中全站拦截规则；浏览器 User-Agent 被渠道层或模型层规则拦下、没有任何可用渠道。

---

### POST /api/user/playground/replay

回看某个模型最近的历史请求，用于确认上一次试跑的真实结果与用量。

网关只记录状态码、token 用量与延迟，**不保存请求消息正文**，因此该接口无法还原对话内容。

**认证:** Web 会话（用户）

**请求体:**
```json
{
  "key_id": 12,
  "model": "qwen3.5-plus"
}
```

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| key_id | number \| null | 否 | 限定只查该密钥下的请求；省略或为 null 时不限制密钥 |
| model | string | 是 | 模型别名（`model_alias`），不能为空 |

**响应 (200):**
```json
{
  "data": {
    "latest": {
      "id": 9021,
      "model_alias": "qwen3.5-plus",
      "real_model": "qwen3.5-plus-2026-01-01",
      "status_code": 200,
      "stream": true,
      "prompt_tokens": 35,
      "completion_tokens": 24,
      "total_tokens": 59,
      "latency_ms": 1604,
      "first_token_latency_ms": 812,
      "error_message": null,
      "created_at": "2026-01-01T12:00:00.000Z"
    },
    "last_success_id": 9021,
    "history": [
      {
        "id": 9021,
        "status_code": 200,
        "total_tokens": 59,
        "latency_ms": 1604,
        "created_at": "2026-01-01T12:00:00.000Z"
      }
    ]
  }
}
```

| 字段 | 类型 | 说明 |
|:---|:---|:---|
| data.latest | object | 最近一次请求（不要求成功）的记录 |
| data.last_success_id | number \| null | 最近窗口内最近一次成功请求的 ID，全部失败时为 null |
| data.history | array | 最近 10 条同模型请求的概要，按 ID 倒序 |

**错误:** `400` 缺少 `model`、请求体为空或不是合法 JSON；`413` 请求体过大；`404` 没有找到该模型的历史请求。

---

## 网关接口 - OpenAI 兼容

所有网关端点通过 API Key 认证。

**CORS:** 默认关闭。管理员在系统设置中开启 `cors_enabled` 后，所有 `/api/v1/*` 和 `/api/ollama/*` 端点会返回 `Access-Control-Allow-Origin: *` 并响应 `OPTIONS` 预检请求，允许浏览器从任意来源跨域调用。

**User-Agent 透传:** 渠道配置了 `user_agent` 时，网关请求固定使用该值；未配置时，如果客户端请求包含 `User-Agent`，网关会原样透传给上游渠道；仍未提供时 OpenAI 协议默认使用 `OpenAI/JS 6.39.0`，Anthropic Messages 协议默认使用 Claude Code UA `claude-cli/2.1.148`。可通过环境变量 `CLAUDE_CODE_USER_AGENT` 覆盖默认 Claude Code UA。

**上游代理:** 渠道配置了 `proxy_url` 时，网关访问该渠道的普通调用、流式调用、模型测试和模型列表探测都会通过该 HTTP(S) 代理转发；未配置时直连上游。

**请求头映射:** 渠道配置了 `header_mappings` 时，网关从客户端请求里取出 `from` 头的原值，以 `to` 为名发往上游。它是纯改名而非赋值，所以没带 `from`、或 `from` 值为空白的请求不会下发 `to`；`to` 命中网关托管头或转发链元数据时保存阶段即拒绝，运行期也会再挡一次（名称重新规范化并校验），既避免客户端值被写进鉴权头，也避免手改库里的脏名称让转发路径抛错。标准转发路径的优先级自低到高为：客户端会话亲和头 → `custom_headers` → `header_mappings` → 网关托管字段（`Content-Type`、`User-Agent`、鉴权头等），因此映射可以覆盖渠道静态值、但压不过托管字段。

**会话亲和头透传:** 客户端请求带了 `X-Opencode-Session` 时，网关把它的原值透传给上游（标准转发路径的 chat_completions / responses / embeddings / images / anthropic_messages 全部生效）；未携带时不下发该头，也不生成默认值。该头按会话变化，无法用渠道级静态 `custom_headers` 表达，因此由网关单独透传；渠道 `custom_headers` 里配置了同名头时以渠道值为准（键名大小写不敏感）。`other` 通用转发本就原样转发全部请求头，不受此规则影响。

**User-Agent 限制（完整版）:** 支持在「全站 / 渠道 / 模型」三级配置 User-Agent 限制规则，用于控制哪些客户端可以访问网关。规则为 JSON 数组，每条规则结构如下：

```json
[
  { "pattern": "Mozilla/*", "mode": "deny", "error_code": 403, "error_message": "该浏览器客户端不被允许访问。" },
  { "pattern": "regex:.*bot.*", "mode": "deny", "error_code": 403, "error_message": "爬虫被拒绝。" },
  { "pattern": "curl/*", "mode": "allow", "error_code": 403, "error_message": "允许 curl 访问。" }
]
```

- `pattern`：匹配模式。支持通配符（`*` 匹配任意字符，不区分大小写），或以 `regex:` 开头表示标准正则表达式（同样不区分大小写）。留空字符串仅匹配未携带 User-Agent 的请求。
- `mode`：`deny` 拒绝 / `allow` 允许。
- `error_code`：拦截时返回 HTTP 状态码，范围 100-599。
- `error_message`：拦截时返回的错误提示。

匹配优先级为「全站 → 渠道 → 模型」：
1. 全站规则优先于渠道与模型；若全站层级命中拒绝，立即拦截。
2. 任何层级配置了规则且命中 `allow`，视为该层级放行。
3. 所有层级均未命中任何规则，则放行请求。

未配置规则（空数组或空字符串）的层级不生效。命中拒绝时返回对应 `error_code` 与 `error_message`，错误响应 `error.param` 为 `user-agent`，并写入访问日志。

渠道/模型级限制在路由选择阶段生效：网关优先选择允许该 User-Agent 的渠道；只有当该模型在用户可访问范围内的所有候选渠道都拒绝该 User-Agent 时，才返回对应的拦截错误。因此某个渠道拒绝并不会直接中断请求，网关会顺延到其它允许该 User-Agent 的可用渠道；全站级命中拒绝仍会立即拦截，不触发顺延。
### POST /api/v1/chat/completions

OpenAI Chat Completions 兼容端点。

**Ollama 路径:** `POST /api/ollama/v1/chat/completions`；路径鉴权版本 `POST /api/ollama/:api_key/v1/chat/completions`。

**认证:** API Key

**请求体:** 标准 OpenAI 格式：
```json
{
  "model": "gpt-4",
  "messages": [
    { "role": "user", "content": "你好" }
  ],
  "stream": false
}
```

**响应:** 标准 OpenAI Chat Completion 响应，支持流式输出（`stream: true`）。

> 模型开启 GitHub Copilot 兼容模式后，网关会默认向上游发送 `chat_template_kwargs.enable_thinking = true` 和 `thinking_token_budget = 1024`，保持思考模式；当请求显式携带 OpenAI 风格 `reasoning_effort` 或 `reasoning.effort` 时，会映射为 vLLM/Qwen 使用的 thinking 参数，且用户已传入的 vLLM 原生参数优先生效。同时会规范化工具调用名称和 ID，并将上游误输出为文本的 `<tool_call>` 转换为结构化工具调用，避免 Copilot 客户端停止工具循环。

> 当系统设置开启「图片自动路由到识图模型」且请求 `messages` 包含图片内容（`image_url` / `input_image`）时，若目标模型未标记「支持识图」，网关会自动改路由到支持识图的模型（优先使用设置中指定的别名，否则从已启用且标记「支持识图」的模型中自动挑选），后续沿用现有失败重试与渠道切换机制。

> 当系统设置开启「模型自动替补」全局开关，若请求的目标模型不存在或被禁用（且未命中通配符 `*`），网关会自动改路由到替补模型：优先使用管理员指定的全局别名，仍为空时从已启用且当前用户可见的模型中按权重（`models.weight` 降序）自动挑选，后续沿用现有失败重试与渠道切换机制。

> 当系统设置开启「达到限额后自动路由」全局开关，若用户配额、速率限制（RPM/QPS/TPM）或模型独立配额（`quota_mode=independent` / `dual`）达到上限，网关会自动改路由到其他可用模型：优先使用管理员指定的全局别名，仍为空时从已启用且当前用户可见的模型中按权重自动挑选。请求包含图片时只会路由到标记「支持识图」的模型。
>
> 限额类型不同，候选模型范围不同：**模型独立配额超限**（`independent` / `dual`）时，候选为任意其他可用模型；**用户配额或速率限制超限**时，候选只包含模型或渠道为 `bypass_group` / `independent`（即不占用户配额）的路由。网关会按权重逐个尝试候选模型并重新检查限额，命中可通过的即采用；全部候选都不可用或仍超限则返回 429。为防止回环，已尝试过的别名会逐步排除，累计尝试上限 10 次。用户级限额检查在整个路由过程中只执行一次并缓存复用，模型独立配额针对每个候选模型重新检查。该功能仅在对话类协议（Chat Completions / Responses / Anthropic Messages / Embeddings）生效，图片生成协议不接入。
>
> 请求包含图片时，为保证路由后请求仍能成功，候选模型必须标记「支持识图」。这与「图片自动路由到识图模型」属不同动机（后者是因为目标模型不支持识图而换，前者是限额路由为了保证成功率），单独关闭「图片自动路由」开关不影响限额路由对识图候选的要求。

> 上述三个功能（模型替补、图片自动路由、限额自动路由）均支持个人设置覆盖：用户可在「个人设置 - 网关行为」中按功能选择「继承全局」（默认，跟随管理员系统设置）、「启用」（强制开启）或「禁用」（强制关闭）。个人设置优先于全局配置，跟随账号生效。

> 流式 Chat Completions 请求转发到上游时，网关会自动附加 `stream_options.include_usage = true`，用于优先记录上游返回的 Token usage 和缓存 Token；上游不返回 usage 时才使用本地分词统计。

> 客户端请求显式带 `stream_options.include_usage = true` 时，结束前回传的 usage 使用与日志/计费侧同一个分词器（按实际命中模型的编码族，非字符数估算）：上游有 usage 就用上游值，上游没给、或给的是 0（部分上游会在流式结束块里回传 0）时改用本地分词结果，prompt 侧按真实模型的请求体计数。本地兜底时 `prompt_tokens` 与 `total_tokens` 和日志同值；`completion_tokens` 按协议含义包含推理 Token，日志里的 `completion_tokens` 只算可见输出、推理单独计入 `output_tps` 与 `total_tokens`，无推理内容时两者相同。

> 当 Chat Completions 请求被路由到 Responses 或 Anthropic Messages 上游时，网关会将 `developer` 消息按系统指令语义转换，避免上游协议不支持 `developer` role 导致请求失败。

> 当 Chat Completions 请求被路由到 Responses 上游时，assistant 消息中的 `reasoning` / `reasoning_content` 会转换为 Responses reasoning item，不会作为 `thinking` 内容块写入 `message.content`。

> 当 Chat Completions 请求被路由到 Responses 或 Anthropic Messages 上游时，`max_completion_tokens` 会映射到目标协议的输出上限字段；`n`、`logprobs`、`top_logprobs`、`presence_penalty`、`frequency_penalty`、`logit_bias`、`seed` 等 Chat 专属字段不会透传到不兼容上游。

**额外响应头:**
```
X-Quota-Limit-Requests-Remaining: 9877
X-Quota-Limit-Tokens-Remaining: 49543211
X-Period-Quota-Requests-Remaining: 988
X-Period-Quota-Tokens-Remaining: 496800
X-Period-Quota-Reset: 2026-05-08T00:00:00.000Z
X-Channel-Quota-Requests-Remaining: 5000
X-Channel-Quota-Tokens-Remaining: 2000000
X-Channel-Period-Quota-Requests-Remaining: 450
X-Channel-Period-Quota-Tokens-Remaining: 1800000
X-Channel-Period-Quota-Reset: 2026-05-08T00:00:00.000Z
```

> `X-Quota-*` 和 `X-Period-Quota-*` 为用户级配额；`X-Channel-Quota-*` 和 `X-Channel-Period-Quota-*` 为渠道级配额（仅渠道 `quota_mode = independent` / `dual` 时返回）；`X-Model-Quota-*` 和 `X-Model-Period-Quota-*` 为模型级配额（仅 `quota_mode = independent` / `dual` 时返回）。配额头仅在配置了对应配额时返回；精简版不会返回 `X-Period-*`、`X-Channel-Period-*` 和 `X-Model-Period-*` 响应头。

---

### POST /api/ollama/api/chat

Ollama Chat 兼容接口，仅支持对话端点。请求会复用 ModelGate 的 API Key 鉴权、模型别名路由、配额、限流、日志和上游协议转换能力。

**路径鉴权:** `POST /api/ollama/:api_key/api/chat`，用于只支持配置 Ollama 服务根地址的客户端。

**认证:** API Key。标准路径支持请求头或 query 参数；路径鉴权版本从 `:api_key` 读取 API Key。

**请求体字段:**

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| model | string | 是 | ModelGate 中配置的模型别名 |
| messages | array | 是 | Ollama 兼容消息数组；历史 assistant 消息中的 `thinking` 会转换为上游协议的推理内容 |
| stream | boolean | 否 | 是否流式返回；未传时按 Ollama 协议默认流式返回 |
| format | string/object | 否 | `json` 或 JSON Schema，会转换为 OpenAI 兼容 `response_format` |
| options | object | 否 | 支持 `temperature`、`top_p`、`seed`、`stop`、`num_predict` 等常用选项 |
| tools | array | 否 | 工具定义，透传为 OpenAI Chat Completions 兼容工具格式 |

**非流式响应示例:**

```json
{
  "model": "gpt-4o-mini",
  "created_at": "2026-05-27T12:00:00.000Z",
  "message": {
    "role": "assistant",
    "content": "你好，有什么可以帮你？",
    "thinking": "可选的推理内容"
  },
  "done": true,
  "done_reason": "stop"
}
```

**流式响应:** NDJSON，每行一个 JSON 对象：

```json
{"model":"gpt-4o-mini","created_at":"2026-05-27T12:00:00.000Z","message":{"role":"assistant","content":"你好"},"done":false}
{"model":"gpt-4o-mini","created_at":"2026-05-27T12:00:01.000Z","done":true,"done_reason":"stop"}
```

---

### GET /api/ollama/api/version

Ollama 版本探测兼容接口，用于 Ollama 客户端连接检测。

**路径鉴权:** `GET /api/ollama/:api_key/api/version`。

**认证:** API Key。标准路径支持请求头或 query 参数；路径鉴权版本从 `:api_key` 读取 API Key。

**请求体:** 无

**响应示例:**

```json
{
  "version": "0.6.4"
}
```

---

### GET /api/ollama/api/tags

Ollama 模型列表兼容接口，返回当前 API Key 可访问的模型别名。

**路径鉴权:** `GET /api/ollama/:api_key/api/tags`。

**认证:** API Key。标准路径支持请求头或 query 参数；路径鉴权版本从 `:api_key` 读取 API Key。

**请求体:** 无

**响应示例:**

```json
{
  "models": [
    {
      "name": "gpt-4o-mini",
      "model": "gpt-4o-mini",
      "modified_at": "2026-05-27T12:00:00.000Z",
      "size": 0,
      "digest": "sha256:...",
      "details": {
        "parent_model": "",
        "format": "modelgate",
        "family": "gpt-4o-mini",
        "families": ["gpt-4o-mini"],
        "parameter_size": "",
        "quantization_level": ""
      }
    }
  ]
}
```

---

### POST /api/ollama/api/show

Ollama 模型详情兼容接口，返回当前 API Key 可访问模型的基础元信息。

**路径鉴权:** `POST /api/ollama/:api_key/api/show`。

**认证:** API Key。标准路径支持请求头或 query 参数；路径鉴权版本从 `:api_key` 读取 API Key。

**请求体字段:**

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| model | string | 是 | ModelGate 中配置的模型别名 |

**响应示例:**

```json
{
  "license": "",
  "modelfile": "FROM gpt-4o-mini",
  "parameters": "num_ctx 131072\nnum_predict 8192",
  "template": "",
  "details": {
    "parent_model": "",
    "format": "modelgate",
    "family": "gpt-4o-mini",
    "families": ["gpt-4o-mini"],
    "parameter_size": "",
    "quantization_level": ""
  },
  "model_info": {
    "general.architecture": "modelgate",
    "general.file_type": 0,
    "general.parameter_count": 0,
    "general.quantization_version": 0,
    "general.context_length": 131072,
    "general.max_output_tokens": 8192,
    "modelgate.context_length": 131072,
    "modelgate.max_output_tokens": 8192,
    "gpt-4o-mini.context_length": 131072
  },
  "capabilities": ["completion", "tools"],
  "modified_at": "2026-05-27T12:00:00.000Z"
}
```

---

### POST /api/v1/messages

Anthropic Messages 兼容端点。

**认证:** API Key

**请求体:** 标准 Anthropic 格式：
```json
{
  "model": "claude-3",
  "max_tokens": 1024,
  "messages": [
    { "role": "user", "content": "你好" }
  ]
}
```

**上游为 Anthropic 协议（透传）时:**

- 同时发送 `x-api-key` 与 `Authorization: Bearer <api_key>`，兼容原生 Anthropic（认 `x-api-key`）及第三方 Claude 兼容代理（部分仅认 `Authorization`）
- 客户端的 `anthropic-version` 头透传给上游，未提供时默认 `2023-06-01`
- 客户端的 `anthropic-beta` 头透传给上游（prompt caching、扩展思考等特性所需）
- 当实际命中的上游协议为 `responses` 时，流式转换会从 `response.completed` 的最终快照补齐未通过 delta 发出的文本与工具调用，避免 Claude Code 等 Anthropic 客户端收到空回复。

**流式 usage（输出 Anthropic 流时）:**

- `message_delta.usage` 同时携带 `input_tokens` 与 `output_tokens`；上游返回缓存 Token 时还携带 `cache_read_input_tokens`、`cache_creation_input_tokens`，便于 CC Switch 等客户端统计 Token 与输出速度。
- 上游不返回 usage、或输出为 0 时，`input_tokens` 与 `output_tokens` 使用本地分词结果兜底，不再返回 0；复用与日志/计费侧同一个按编码族缓存的 tokenizer 与实际命中模型，统计正文与推理内容。
- `message_start.usage.input_tokens` 在上游未提供时改用本地请求体分词结果；`output_tokens` 在 `message_start` 按协议恒为 0，真实值在 `message_delta` 给出。

**metadata 字段处理:**

- `metadata` 是 Anthropic Messages 的合法字段，但只定义 `user_id`。由 `/api/v1/chat/completions`、`/api/v1/responses` 跨协议转换发往 `anthropic_messages` 上游时，网关只下发 `user_id`（OpenAI 侧的其余键会被严格上游判为未知输入）。
- OpenAI 的 `user` 与 Anthropic 的 `metadata.user_id` 语义一致：`metadata` 未给出字符串 `user_id` 时用 `user` 兜底；两者都没有时整体不下发 `metadata`。
- 跨协议转换发往 `chat_completions` / `responses` 上游时，`metadata` 需为非空对象、键值均为字符串，且不超过 16 对、键不超过 64 字符、值不超过 512 字符；不满足时整体不下发（严格上游会以 400 拒绝）。
- 跨协议转换发往 `chat_completions` / `responses` 上游时，客户端显式传入 `store: false`（不落库）同样整体不下发 `metadata`，网关不改写其 `store` 值；Anthropic 源请求的 `store` 不参与判定（Anthropic Messages 无该字段，网关按未指定处理）。
- 同协议透传（Anthropic → Anthropic、Chat → Chat、Responses → Responses）不校验、不改写 `metadata`，客户端传入的内容原样转发。
- 仅跨协议转换发往 `chat_completions` / `responses` 上游、且 `metadata` 可下发时，网关才补 `store: true`（OpenAI 要求 `metadata` 必须配合 `store` 才被接受）；同协议透传不补也不改写。
- 网关自身不向 `anthropic_messages` 上游注入 `store`：Anthropic Messages 并无该字段，注入会被严格上游当作未知参数返回 400；同协议透传时客户端显式传入的 `store` 仍会原样转发，网关不做剥离。
- 反向转换（`chat_completions` / `responses` 请求转 Anthropic 上游）时，网关会剥离 `store` 等 OpenAI 专有字段，避免泄漏到 Anthropic 上游。
- `other` 通用转发不经过协议转换，请求体原样透传，不在上述改写范围内。
- 渠道配置了 `request_body_omit` 且包含 `metadata` 时，以上所有规则都不再生效：网关在完成协议转换后、发往该渠道上游前统一删除 `metadata`，因此在跨协议出口被 `user` 兜底出来的 `metadata.user_id` 也一并消失，`store` 也不会被注入。该剔除对同协议透传同样生效（同协议路径不校验、不改写 `metadata`，但会按该配置删除字段）。`other` 通用转发路径请求体原样转发、不经过该处理，`request_body_omit` 对其不生效（同上一条）。

---

### POST /api/v1/responses

OpenAI Responses API 兼容端点。

**认证:** API Key

**路由与工具兼容性:**

- 该端点会按模型配置路由到 `responses`、`chat_completions` 或其他可兼容的上游协议。
- 当实际命中的上游协议为原生 `responses` 时，保留 Responses 原生工具能力。
- 当实际命中的上游协议为 `chat_completions` 时，网关会尽量兼容：仅转发可映射为 OpenAI function calling 的 `function tools`，忽略 `namespace`、`custom` 等无法映射的 Responses 原生 tools。
- 若 `tool_choice` 在过滤后已不再有效，网关会自动降级为 chat 上游可接受的形式（如 `auto` 或省略）。
- 当 Responses 请求被路由到 `chat_completions` 上游时，网关会将 `developer` 消息角色转换为 `system`，避免 Codex 等客户端的开发者消息被 Chat 上游拒绝。
- 当 Responses 请求中的思考内容被路由到 `chat_completions` 上游时，网关不会将 `thinking` 作为 `messages[].content` 内容块发送，也不会伪造 `reasoning` / `reasoning_content` 字段（Chat 上游普遍不识别，反而会被严格上游拒绝）；assistant 思考内容会被剥离，文本与工具调用按原顺序保留。连续工具调用会合并到同一条 assistant `tool_calls`，对应 tool 结果会紧跟其后，避免生成 Chat 上游拒绝的未闭合工具调用历史。
- `tool_choice` 为 `none` 时，若上游协议为 Anthropic Messages，网关会同时省略 `tools` 与 `tool_choice`：Anthropic 缺省 `tool_choice` 为 `auto`，仅省略 `tool_choice` 会让模型仍可自行调用工具，语义反转。
- 工具未提供 `parameters`（无参工具）时，网关会补上空的 object schema（`{"type":"object","properties":{}}`），避免严格上游拒绝缺失或为 null 的该字段。

**流式响应说明:**

- 流式 Responses 响应在上游正常 EOF 但缺少最终 `response.completed` 时，会由网关补齐标准完成事件，避免客户端因缺少 `response.completed` 而报流提前结束。
- 流式 Responses 响应在上游只在 `response.completed` 最终快照中提供文本或工具调用时，网关会补发对应增量事件，确保跨协议转换和 Responses 客户端都能收到完整输出。
- 流式 Responses 响应在上游只通过 `response.output_item.done`、`response.content_part.done`、`response.output_text.done` 或 reasoning done 事件提供最终文本/思考内容时，网关也会补发对应增量，并纳入本地 Token 统计。
- 流式 Responses 响应的工具调用参数按追加语义下发：`response.output_item.added` 里的 `arguments` 不作为已下发内容（官方上游这里恒为空串，部分兼容上游会先给完整参数、随后又把同一段参数当增量重发，照抄会让客户端拼出重复参数）。网关先累积上游给出的参数，`response.function_call_arguments.done`、`response.output_item.done` 与 `response.completed` 快照在参数能接在已下发内容之后时补差值下发；若上游在终止事件里改写了参数、与已下发内容对不上，则保留已下发内容，不追加第二段 JSON。上游只在 `added` 里给过参数、之后没有任何参数事件时，在流收尾补发一次，避免参数丢失。
- 流式 Responses 响应的 `tool_call_start` 推迟到工具名可用时下发。部分上游在 `response.output_item.added` 里不给 `name`，到 `response.output_item.done` 或 `response.completed` 才给出，而 Anthropic 出口会在 `content_block_start` 时固化名称，先发空名无法再纠正。名称始终缺失时仍在收尾声明，避免调用整体丢失。
- 最终 `response.completed` / `response.incomplete` / `response.failed` 里的 `usage` 不会缺失：上游返回了 usage 就用上游值；上游没给、或输出为 0 时用与日志/计费侧同一个分词器（按实际命中模型的编码族）本地兜底，统计正文、推理与工具名及参数，`input_tokens` 按真实模型的请求体计数。本地兜底时 `input_tokens` 与 `total_tokens` 和日志同值；`output_tokens` 按协议含义包含推理 Token，日志里的 `completion_tokens` 只算可见输出、推理单独计入 `output_tps` 与 `total_tokens`，无推理内容时两者相同。

---

### POST /api/v1/embeddings

OpenAI Embeddings 兼容端点，直通上游 `/embeddings`，不参与 Chat Completions / Responses / Claude Messages 协议转换。

**认证:** API Key

**请求体:** 标准 OpenAI Embeddings 格式：
```json
{
  "model": "text-embedding-3-small",
  "input": "你好"
}
```

**响应:** 标准 OpenAI Embeddings 响应。

---

### POST /api/v1/images/generations

OpenAI Images 兼容端点，直通上游 `/images/generations`，不参与 Chat Completions / Responses / Claude Messages 协议转换。

**认证:** API Key

**请求体:** 标准 OpenAI Images 格式：
```json
{
  "model": "dall-e-3",
  "prompt": "a white siamese cat",
  "n": 1,
  "size": "1024x1024",
  "response_format": "url"
}
```

**响应:** 标准 OpenAI Images 响应：
```json
{
  "created": 1234567890,
  "data": [
    {
      "url": "https://..."
    }
  ]
}
```

---

### POST /api/v1/images/edits

OpenAI Images Edits 兼容端点，直通上游 `/images/edits`，支持 multipart/form-data 上传图片进行编辑。

**认证:** API Key

**请求体:** `multipart/form-data` 格式：

| 字段 | 类型 | 必填 | 说明 |
|:---|:---|:---|:---|
| model | string | 是 | 模型别名 |
| image | file | 是 | 参考图片文件 |
| prompt | string | 是 | 编辑指令 |
| mask | file | 否 | 遮罩图片 |
| n | int | 否 | 生成数量 |
| size | string | 否 | 图片尺寸 |
| response_format | string | 否 | `url` 或 `b64_json` |

**响应:** 标准 OpenAI Images 响应。

---

### GET /api/v1/models

获取当前 API Key 可用的模型列表；若所属用户组设置了渠道白名单，只返回该用户实际可命中渠道上的模型。

**Ollama 路径:** `GET /api/ollama/v1/models`；路径鉴权版本 `GET /api/ollama/:api_key/v1/models`。

**认证:** API Key

**响应:**
```json
{
  "object": "list",
  "data": [
    { "id": "gpt-4", "object": "model" }
  ]
}
```

---

### 通用转发 /api/v1/*（兜底）

通用（Other）转发端点，兜底所有未被上述具体端点匹配的 `/api/v1/*` 路径（如 `/api/v1/rerank`、`/api/v1/moderations`、`/api/v1/audio/*`、`/api/v1/files` 等上游自定义端点）。网关不对其做协议转换，而是**原样透传**请求到目标渠道的上游地址。

> 因此无需为 rerank、audio、files 等上游端点逐个新增专用端点，通用兜底即可覆盖：客户端把上游路径写在 URL 中（如 `/api/v1/rerank`），由 `model` 字段指定目标渠道。

**认证:** API Key

**请求方法:** POST（OPTIONS 用于 CORS 预检）

**目标渠道的确定:** 通过请求体中的模型别名复用现有路由与权限体系，而非在路径中指定渠道。请求体 JSON 必须包含 `model` 字段（即模型别名）：

```json
{ "model": "gpt-4", "input": "..." }
```

网关按 `model` 别名解析可访问的模型，再按现有权重/渠道白名单/UA 限制选出目标渠道，将请求体**原样转发**到 `<channel.base_url>/<捕获路径>`（保留原始 query 字符串）。`base_url` 末尾的固定协议路径（如 `/chat/completions`）会被规范化去除，仅拼接捕获到的路径。

**转发行为:**

- 请求体以原始字节原样透传（仅读取 `model` 字段用于路由，不修改其余内容）；请求头原样转发（去除 `connection`、`content-length`、`host`、`cookie`、`proxy-authorization` 等逐跳头与网关自身的鉴权头）。
- query 字符串原样透传，但转发前会剔除网关自身的鉴权参数（`api_key`、`token`），避免将它们泄漏给上游。
- 网关鉴权（API Key）被剥离，改为注入目标渠道的 `api_key`：`Authorization: Bearer <api_key>` 与 `x-api-key: <api_key>` 同时注入，兼容 OpenAI 与 Anthropic 风格上游。
- 客户端 `anthropic-version`、`anthropic-beta`、自定义请求头等按原样转发。
- 响应原样透传（去除 `content-encoding`、`content-length`、`set-cookie` 等由网关重算或不应落到网关域的头），包含上游返回的状态码与响应体。

**权限与配额:**

- 复用 API Key 鉴权、模型别名可见性（公开/白名单）、用户组渠道白名单、全站/渠道/模型级 User-Agent 限制。
- 仅计入请求次数配额；Token 用量在通用转发中无法可靠统计，故不计入 Token 配额（日志中 `total_tokens` 记为 `null`）。

> **运维约束（安全）:** 通用转发会命中目标渠道 `base_url` 下的**任意路径**。请勿将 `other` 协议的渠道 `base_url` 指向内网地址、云元数据端点（如 `169.254.169.254`）或需管控的内部服务，否则持有该渠道下任一模型别名访问权限的用户可被用于内网探测。该端点的访问范围等同于该渠道下模型别名的可见性范围，与普通端点一致。

**示例:**

```bash
# 转发到 gpt-4 所属渠道的 /rerank 端点（无需为 rerank 单独建专用接口）
curl https://your-domain:3000/api/v1/rerank \
  -H "Authorization: Bearer sk-gw-xxxxx" \
  -H "Content-Type: application/json" \
  -d '{ "model": "gpt-4", "query": "...", "documents": ["...", "..."] }'
```

> 若请求体缺失 `model` 字段、当前用户无权访问该模型、或用户组无可用渠道，返回与常规网关端点一致的 400 / 403 / 404 错误。

**渠道与模型管理中的协议:** 在渠道与模型的「支持协议」中可选择 `other`（Other 通用转发）来标记该渠道/模型仅用于兜底透传。该选项仅作管理标识，不参与具体协议端点的路由匹配（具体协议端点仍按各自协议过滤）；通用转发请求通过 `/api/v1/<path>` 按 `model` 别名解析渠道，与渠道是否勾选其它协议无关。模型探测对 `other` 协议无标准探测接口，测试时返回提示。

---

## 错误格式

所有错误遵循统一格式：

```json
{
  "error": {
    "message": "错误描述",
    "type": "invalid_request_error",
    "param": "None",
    "code": "400"
  }
}
```

| HTTP 状态码 | 含义 |
|:---|:---|
| 400 | 请求参数错误 |
| 401 | 认证失败 |
| 403 | 禁止访问（功能未开启） |
| 404 | 资源不存在 |
| 409 | 冲突（如重名） |
| 429 | 请求过于频繁 |
| 502 | 上游服务错误 |
| 504 | 上游请求超时 |

---

## JSONL 请求日志

支持将请求日志以 JSONL 格式写入文件，用于审计和分析。

**环境变量:**

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `JSONL_LOG_ENABLED` | 未设置（禁用） | 设为 `1` 启用 JSONL 日志 |
| `JSONL_LOG_PATH` | `<data_dir>/request-logs.jsonl` | JSONL 文件路径 |

启用后每个请求完成时异步写入一行 JSON 记录，采用批量异步写入避免阻塞请求处理。

**JSONL 行格式:**
```json
{"timestamp":"2026-05-08T12:00:00.000Z","user_id":1,"key_id":7,"channel_id":2,"model_alias":"gpt-4","real_model":"gpt-4-turbo","stream":1,"status_code":200,"estimated_tokens":200,"prompt_tokens":100,"completion_tokens":50,"total_tokens":150,"token_source":"usage","metadata":{"token_usage":{"remote":{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150,"cache":{"read_tokens":32,"creation_tokens":0,"miss_tokens":68}}}},"latency_ms":1234,"first_token_latency_ms":300,"output_tps":45.5,"route_attempts":1,"attempted_channels":"openai-main","skipped_channels":null,"error_message":null,"client_ip":"1.2.3.4","user_agent":"OpenAI/JS 6.39.0"}
```

> 异步批量写入：队列容量 1024，每批 64 条或 100ms 间隔刷新落盘。队列满时请求会等待入队（不丢日志）。

> `model_alias` 记录客户端请求时传入的模型名（不存在的模型被自动替补或通配符转发时，仍记录原始请求名，便于排障）；`real_model` 为实际路由到的上游真实模型名。未成功路由的拒绝请求（如模型不存在、无权限、限流）日志中 `model_alias` 仍为请求名、`real_model` 为 `null`。

## 速率限制与配额

- **RPM / QPS / TPM:** 用户级速率限制，`-1` 表示不限制
- **quota_tokens / quota_requests:** 总量配额，`null` 表示不限制（用户级 `null` 表示继承组，`-1` 表示显式不限制并覆盖组）
- **渠道配额:** 渠道可配置总量配额和周期配额。是否参与判定、是否放行用户组限制由渠道的 `quota_mode` 控制，与模型的 `quota_mode` 相互独立：任一级要求绕过用户组限制（模型或渠道为 `bypass_group` / `independent`）即跳过用户配额与速率检查；渠道自身配额仅在渠道为 `independent` / `dual` 时检查，耗尽返回 429
- **渠道配额模式:** 渠道的 `quota_mode` 控制渠道自身配额与用户组限制的生效关系（默认 `dual`，与历史行为一致）
  - `follow_group`：仅受用户组配额和速率限制，渠道自身配额及其周期档不生效，用量仍累加到渠道计数器
  - `bypass_group`：跳过用户组配额检查和速率限制检查，渠道自身配额也不生效
  - `independent`：跳过用户组限制，改为检查渠道自身的配额配置；未配置任何渠道配额与周期档时该渠道不受配额约束
  - `dual`：同时受用户组配额与速率限制和渠道自身配额约束，任一超限即拒绝
  - 未识别的模式取值按 `dual` 处理，避免脏数据静默关闭渠道配额
- **模型配额模式:** 模型的 `quota_mode` 控制模型自身配额与用户组限制的生效关系
  - `follow_group`（默认）：受用户组配额和速率限制约束，用量计入用户配额
  - `bypass_group`：跳过用户组配额检查和速率限制检查，用量仍计入账户总用量，只是不参与用户配额拦截
  - `independent`：跳过用户组限制，改为检查模型自身的配额配置，用量仍计入账户总用量，只是不参与用户配额拦截
  - `dual`：同时受用户组配额与速率限制和模型自身配额约束，任一超限即拒绝，用量同时计入用户配额与模型配额
- **模型独立配额在候选实例上检查:** `independent` / `dual` 模型的配额检查覆盖实际请求的每个候选实例。请求先按权重选定首选模型检查配额，上游失败切换渠道（多渠道重试）后，若新的候选模型为 `independent` / `dual`，网关同样在请求前检查其配额；配额不足的候选被跳过继续选路，全部候选均不可用（含配额不足）时返回 429，不会出现配额检查与实际扣量模型不一致的情况
- **模型倍率:** `token_multiplier` 和 `request_multiplier` 控制计费扣量
  - 实际扣除 Token = 使用量 x token_multiplier
  - 实际扣除请求次数 = 请求次数 x request_multiplier
  - 支持小数累积（如 0.1 倍率，10 次请求累积扣 1 次）
- **模型级并发:** 每个模型维护独立的并发信号量。模型的 `max_concurrency` 为 0 时使用渠道并发限制，大于 0 时实际生效值为 `min(模型并发, 渠道并发)`
- 用户限制未设置时自动继承所属用户组的配置：速率字段 `-1`、配额量字段 `null` 表示继承组；用户配额量传 `-1` 则为显式不限制，不再回退组

## 上游重试与熔断

- **候选遍历与换渠道:** 选路按「候选渠道」逐个遍历，不再只取一次首选路由。同一别名下的多个渠道（含低权重渠道）都是候选，前一个候选不可用或被上游拒绝时按排序继续尝试下一个，直到候选耗尽或达到重试上限
- **预检失败不消耗重试预算:** 渠道并发获取失败（并发已满 / 熔断）、渠道配额耗尽、用户配额拦截、模型独立配额不足都发生在真正发起上游请求之前，**不计入**「最大路由尝试次数」，其行为也不受「开启自动切换」开关影响。因此高权重渠道配额耗尽时会自动使用同别名下配置了独立配额的低权重渠道；只有真正打到上游的次数才受该开关与次数上限约束
- **预检失败单独记录:** `route_attempts` 与 `attempted_channels` 只反映**真正打到上游**的渠道，回答「实际发了几次上游请求」；因预检被跳过的候选写入新字段 `skipped_channels`（渠道名以 ` -> ` 连接），两者在请求日志里分别展示。失败日志的 `error_message` 会带上最后一次预检原因（如「渠道 Token 配额已用尽」「渠道已熔断：xxx」「渠道并发已满：xxx」）
- **候选遍历上限:** 候选遍历另有一道兜底上界，仅按**实际访问到的候选数**计数，不与「最大路由尝试次数」共用退出条件，因此不会在预算未用尽时提前截断健康候选。正常配置下候选遍历会因排除集合单调增长自然收敛，上界不会触发；一旦触发，只停止拉取新候选（已取出的候选照常处理、同渠道重试照常进行），并在真实预检原因后追加「；候选遍历达到上界，已放弃剩余候选」，不覆盖原原因

- **自动重试完全按状态码判定:** 上游返回配置的状态码时自动切换到其他候选渠道，最大重试次数可配置；关闭「开启自动切换」后上游报错不再换渠道（预检失败的换渠道行为不受影响）。**判定不解析响应报文内容**，只看状态码
- **触发换渠道的状态码可配置（渠道级 + 全局默认）:** 全局默认在「系统设置 → 网关 → 触发换渠道的状态码」，用逗号分隔填写；单个渠道可在「渠道管理 → 编辑渠道」里单独覆盖，留空即沿用全局默认。内置默认（全局也留空时）为 `401`、`402`、`403`、`429`
- **`5xx` 始终换渠道且不可关闭:** `5xx` 表示上游自身故障，与调用方请求无关，因此无条件换渠道并计入熔断，不受状态码配置影响
- **渠道余额/额度耗尽需显式配置 `400`:** 部分上游在渠道自身余额/额度耗尽时返回业务 `400`（报文如 `You have insufficient credits to make this request.`、`You exceeded your current quota`、`insufficient_quota`、`账户余额不足`）。这类报错的成因在渠道侧，但**网关不再通过读取响应文本去猜测**：把 `400` 填进该渠道（或全局）的状态码列表即可让它换渠道。这样调用方参数错误与渠道额度耗尽由管理员显式区分，不存在文案识别误差
- **为什么不按报文识别:** 上游额度文案形态无穷（各家中转、各版本、中英混排），且中文没有词边界，`额度已用尽` 会整串出现在 `unknown parameter: 额度已用尽告警开关` 这类参数名里。关键词方案在「不误判调用方参数错误」与「不漏判真实额度文案」之间无法同时成立，且需要预读响应体、给慢速上游带来额外等待，因此改为按状态码显式配置
- **不再预读响应体:** 判定只看状态码，因此网关不再为 `4xx` 克隆并读取响应前缀。上游错误响应体仅在正常解析与透传时读取一次，既避免了慢速大响应体的额外等待，也避免了「预读 + 重读」的二次读取
- **熔断机制:** 连续失败 3 次后暂停该渠道 15 秒，可通过设置开关关闭；被熔断的渠道在选路评分中得分归零并被跳过，自动使用其他候选渠道
- **计入熔断的状态:** `5xx` 恒计入；`4xx` 按同一份状态码配置计入（默认 `401`/`402`/`403`/`429`，反映凭据失效、计费欠费或被限流）。调用方请求本身的问题（`400`/`404`/`422` 等，未配置时）不计入熔断，避免多用户连续触发把健康渠道误熔断。`2xx`/`3xx` 永不因状态码计入熔断
