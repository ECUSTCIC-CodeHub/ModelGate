// 「自动同步排除模型」：按上游模型 ID 匹配，`*` 匹配任意字符且忽略大小写。
// 存储形态是 JSON 字符串数组，管理端按「每行一个」编辑；只作用于定时任务，
// 手动同步（单渠道/批量/立即同步）仍按调用方选择创建。
export const AUTO_SYNC_EXCLUDE_MAX_ENTRIES = 50;
export const AUTO_SYNC_EXCLUDE_MAX_LENGTH = 255;

export type AutoSyncExcludeResult =
  | { ok: true; patterns: string[] }
  | { ok: false; error: string };

// 通配匹配用「按 * 分段 + indexOf」的线性算法，不编译正则：
// 上游模型 ID 长度不受控，贪婪 `.*` 在多个 * 与长 ID 组合下会指数级回溯，
// 而定时任务跑在网关主事件循环上，一旦卡住会影响整站。
// 入参与规则都先按小写传入，避免对同一份规则在每个模型 ID 上重复做大小写转换。
function globMatchesLowered(loweredPattern: string, loweredValue: string): boolean {
  const segments = loweredPattern.split("*");
  if (segments.length === 1) return loweredValue === loweredPattern;

  const first = segments[0];
  const last = segments[segments.length - 1];
  if (!loweredValue.startsWith(first)) return false;
  if (last !== "" && !loweredValue.endsWith(last)) return false;

  // 中段只能落在「首段之后、尾段之前」；首尾重叠时直接不匹配
  const endLimit = loweredValue.length - last.length;
  if (endLimit < first.length) return false;

  let position = first.length;
  for (let index = 1; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (segment === "") continue;
    const found = loweredValue.indexOf(segment, position);
    if (found === -1 || found + segment.length > endLimit) return false;
    position = found + segment.length;
  }
  return true;
}

export function validateAutoSyncExcludes(value: unknown): AutoSyncExcludeResult {
  if (value === undefined || value === null) return { ok: true, patterns: [] };
  if (!Array.isArray(value)) return { ok: false, error: "自动同步排除模型需为字符串数组。" };
  if (value.length > AUTO_SYNC_EXCLUDE_MAX_ENTRIES) {
    return { ok: false, error: `自动同步排除模型最多 ${AUTO_SYNC_EXCLUDE_MAX_ENTRIES} 条。` };
  }

  const patterns: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") return { ok: false, error: "自动同步排除模型需为字符串数组。" };
    const pattern = item.trim();
    if (pattern === "") continue;
    // 按 Unicode 码点计数，避免 emoji 等代理对被算成两个字符
    if ([...pattern].length > AUTO_SYNC_EXCLUDE_MAX_LENGTH) {
      return { ok: false, error: `单条排除规则长度不能超过 ${AUTO_SYNC_EXCLUDE_MAX_LENGTH} 个字符。` };
    }
    // 大小写不敏感去重：上游模型 ID 在不同渠道里大小写可能不一致
    const key = pattern.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    patterns.push(pattern);
  }
  return { ok: true, patterns };
}

type ParsedAutoSyncExcludes = {
  patterns: string[];
  // 库里存了非空值但无法解析（手工改坏、超限等）：调用方应 fail-closed，
  // 不能静默退化成「不排除」而创建管理员本想排除的模型
  dirty: boolean;
};

export function parseAutoSyncExcludesResult(raw: unknown): ParsedAutoSyncExcludes {
  if (typeof raw !== "string" || raw.trim() === "") return { patterns: [], dirty: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { patterns: [], dirty: true };
  }
  const result = validateAutoSyncExcludes(parsed);
  return result.ok ? { patterns: result.patterns, dirty: false } : { patterns: [], dirty: true };
}

// 读库容错入口：用于表单回填等只需合法项的场合，脏值按「不排除」展示
export function parseAutoSyncExcludes(raw: unknown): string[] {
  return parseAutoSyncExcludesResult(raw).patterns;
}

export function stringifyAutoSyncExcludes(patterns: string[]): string | null {
  const result = validateAutoSyncExcludes(patterns);
  if (!result.ok || result.patterns.length === 0) return null;
  return JSON.stringify(result.patterns);
}

export function formatAutoSyncExcludeInput(raw: unknown): string {
  return parseAutoSyncExcludes(raw).join("\n");
}

// 解析失败返回 null，由调用方拦下并提示，避免非法项往返一次后端才报错
export function parseAutoSyncExcludeInput(value: string): string[] | null {
  const patterns = value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const result = validateAutoSyncExcludes(patterns);
  return result.ok ? result.patterns : null;
}

export function isAutoSyncExcluded(modelId: string, patterns: string[]): boolean {
  if (patterns.length === 0) return false;
  const loweredValue = modelId.toLowerCase();
  return patterns.some((pattern) => globMatchesLowered(pattern.toLowerCase(), loweredValue));
}
