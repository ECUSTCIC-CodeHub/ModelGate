import { getEncoding, getEncodingNameForModel } from "js-tiktoken";
import type { Tiktoken, TiktokenEncoding, TiktokenModel } from "js-tiktoken";

// js-tiktoken 的 getEncoding/encodingForModel 每次调用都会重新解析词表并重建 rank 表，
// 单次在 cl100k_base 上约 300ms、o200k_base 上约 700ms，且全是同步 CPU 计算。
// 每次请求要数 prompt、completion、reasoning 三处 token，逐次新建编码器会把这些
// 同步耗时空转成事件循环阻塞（实测单请求可达 2s），必须按编码族缓存复用。
// 键是编码族名而不是模型名，条目上限就是 JsTiktoken 支持的 6 种编码；
// 常用只有 cl100k_base(55MB) 与 o200k_base(118MB)，与改造前两个模块级单例的内存占用相同。
const encoders = new Map<TiktokenEncoding, Tiktoken>();

const FALLBACK_ENCODING: TiktokenEncoding = "cl100k_base";
const O_SERIES_ENCODING: TiktokenEncoding = "o200k_base";

// o1/o3/o4 推理系模型用 o200k_base。js-tiktoken 的前缀表并不覆盖所有变体
// （如裸 o4 会抛 Unknown model），未命中时会退回 cl100k_base 而系统性低估 token 数。
function isOSeriesModel(model: string) {
  for (const prefix of ["o1", "o3", "o4"]) {
    if (!model.startsWith(prefix)) continue;
    const rest = model.slice(prefix.length);
    if (rest === "" || rest[0] === "-" || rest[0] === "." || (rest[0] >= "0" && rest[0] <= "9")) return true;
  }
  return false;
}

function getEncoder(encoding: TiktokenEncoding): Tiktoken {
  let encoder = encoders.get(encoding);
  if (!encoder) {
    encoder = getEncoding(encoding);
    encoders.set(encoding, encoder);
  }
  return encoder;
}

function encodingForModelName(model: string): TiktokenEncoding {
  if (isOSeriesModel(model)) return O_SERIES_ENCODING;
  try {
    return getEncodingNameForModel(model as TiktokenModel);
  } catch {
    // 非 OpenAI 模型（claude、deepseek 等）不在 js-tiktoken 的表里，
    // 退回 cl100k_base 作为估算口径
    return FALLBACK_ENCODING;
  }
}

// js-tiktoken 的 BPE 编码在「高度重复/无分词边界的串」上会退化为 O(n^2)：实测重复中文
// 512 字符约 0.4s、1024 约 1.7s、4K 约 27s，且是同步 CPU，会直接冻结事件循环（线上表现为全站 504）。
// 该函数是纯兜底（上游返回 usage 时根本不调用，见 resolveTokenUsage/usage-fallback 的懒求值），
// 只有「上游未返回 prompt_tokens」的罕见场景才会走到这里。
// 为兼顾精度与安全：正常文本（含空格/标点/换行、字符多样）在长度上限内保持精确编码；
// 病态串（局部高度重复）或超长文本改用长度估算，保证最坏情况有界、绝不死锁。
// 长度上限取 512：正常 chat prompt 绝大多数不超过，且 512 内线性慢的极端输入（如罕见字符）也在数百 ms 内。
// 超过 512 一律估算，不会进入编码器，因此不存在「超长串进入 BPE」的 O(n^2) 风险。
const MAX_TOKENIZE_CHARS = 512;
// 滑动窗口大小：以固定窗口检测「局部」重复，使判定与总长度解耦（全局多样性会随长度单调下降而失效）。
const REPETITION_WINDOW = 256;
// 步长取窗口一半，重叠扫描，消除病态块恰好横跨两个窗口边界的接缝盲区。
// 残留：长度 < 一个窗口且窗口内占比不足的病态块仍走精确路径，但受 512 长度上限约束，最坏代价有界（数十 ms）。
const REPETITION_STEP = REPETITION_WINDOW / 2;

// 是否存在「局部高度重复」的窗口：窗口内非空白字符多样性极低，或非空白相邻字符重复率过高。
// 正常文本（英文/代码/JSON/markdown/含标点中文/CSV/日志）不会命中；重复字符/重复标点/复读会命中。
function hasRepetitiveWindow(text: string): boolean {
  if (text.length < REPETITION_WINDOW) return false;
  for (let start = 0; start + REPETITION_WINDOW <= text.length; start += REPETITION_STEP) {
    const uniq = new Set<number>();
    let nonWhitespace = 0;
    let sameAdjacent = 0;
    let prev = -1;
    for (let i = start; i < start + REPETITION_WINDOW; i += 1) {
      const code = text.charCodeAt(i);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        prev = -1;
        continue;
      }
      uniq.add(code);
      nonWhitespace += 1;
      if (prev === code) sameAdjacent += 1;
      prev = code;
    }
    if (nonWhitespace < 32) continue;
    if (uniq.size / nonWhitespace < 0.05 || sameAdjacent / nonWhitespace > 0.5) return true;
  }
  return false;
}

export function countTextTokens(text: string, model: string) {
  if (!text) return 0;
  try {
    if (text.length > MAX_TOKENIZE_CHARS || hasRepetitiveWindow(text)) return Math.ceil(text.length / 4);
    return getEncoder(encodingForModelName(model)).encode(text).length;
  } catch {
    return Math.ceil(text.length / 4);
  }
}
