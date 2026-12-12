export type FileEncoding = "utf-8" | "gb18030" | "gbk";

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

const LEADING_TRAILING_BLANK_LINES = /^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g;
const TRAILING_SEPARATORS = /[\s_\-—–·.,，:：(（【[{]+$/;
const TRAILING_VOLUME_PREFIX = /(?:第|卷|部|集|册|part|vol\.?|book)\s*$/i;
const BOUNDARY_START = /^[\d\s_\-—–·.,，:：(（【[{第卷部集册]/;

export function isSupportedEncoding(value: string): value is FileEncoding {
  return value === "utf-8" || value === "gb18030" || value === "gbk";
}

/** 去除 .txt 扩展名并截断到书名长度上限。 */
export function stripTxtExtension(filename: string): string {
  return filename
    .replace(/\.txt$/i, "")
    .slice(0, 80)
    .trim();
}

/** 检测样本中是否包含编码转换失败产生的替换字符。 */
export function hasGarbledSamples(samples: readonly string[]): boolean {
  return samples.some((sample) => sample.includes("\uFFFD"));
}

/** 仅裁剪预览展示的首尾空白行，保留段落内空行，不改动任何源文本。 */
export function formatSamplePreview(sample: string): string {
  return sample.replace(LEADING_TRAILING_BLANK_LINES, "");
}

/**
 * 为紧凑文件行提取一行正文摘录：优先取「中间」样本以避开网文开头/结尾的站点广告，
 * 返回首个非空行并折叠连续空白，不改动源文本。
 */
export function extractSingleLineExcerpt(samples: readonly string[]): string {
  const ordered =
    samples.length >= 2
      ? [samples[1], samples[0], ...samples.slice(2)]
      : samples;
  for (const sample of ordered) {
    for (const rawLine of sample.split(/\r?\n/)) {
      const line = rawLine.replace(/\s+/g, " ").trim();
      if (line) return line;
    }
  }
  return "";
}

/** 仅重排带编号的文件，序章、番外等保留选入位置。 */
export function sortNumberedFiles<T extends { filename: string }>(
  files: T[],
): T[] {
  const numbered = (file: T) => /\d/.test(file.filename);
  const ordered = files.filter(numbered);
  if (ordered.length < 2) return files;
  ordered.sort((a, b) => naturalCollator.compare(a.filename, b.filename));
  let index = 0;
  return files.map((file) => (numbered(file) ? ordered[index++] : file));
}

/**
 * 根据待导入文件名推断默认书名：
 * - 单文件直接使用去扩展名后的文件名；
 * - 多文件仅在公共前缀落在明确边界（分隔符、分卷前缀或数字起始）时提取公共书名，
 *   避免把仅共享首字或前几个字母的无关书名误截断。
 */
export function inferBookTitle(files: readonly { filename: string }[]): string {
  const stems = files.map((file) => stripTxtExtension(file.filename));
  const first = stems[0] ?? "";
  if (stems.length < 2) return first;

  let prefix = first;
  for (let i = 1; i < stems.length && prefix.length > 0; i++) {
    const stem = stems[i];
    let matched = 0;
    const limit = Math.min(prefix.length, stem.length);
    while (matched < limit && prefix[matched] === stem[matched]) matched++;
    prefix = prefix.slice(0, matched);
  }
  if (!prefix) return first;

  const remainders = stems.map((stem) => stem.slice(prefix.length));
  // 若公共前缀刚好截断在一串数字中间（如 "书名 01" 与 "书名 02" 共享 "书名 0"），退回数字前。
  if (/\d$/.test(prefix) && remainders.some((rest) => /^\d/.test(rest))) {
    prefix = prefix.replace(/\d+$/, "");
  }

  const endsWithSeparator = TRAILING_SEPARATORS.test(prefix);
  const endsWithVolumePrefix = TRAILING_VOLUME_PREFIX.test(prefix);
  const remaindersAtBoundary = remainders.every(
    (rest) => rest.length === 0 || BOUNDARY_START.test(rest),
  );
  if (!endsWithSeparator && !endsWithVolumePrefix && !remaindersAtBoundary) {
    return first;
  }

  let cleaned = prefix.replace(TRAILING_SEPARATORS, "");
  // 仅当未以分隔符截断、且剩余部分紧接分卷数字/标识时，才剥离前缀末尾的「第 / 卷 / vol / part」字样，
  // 避免把《山海长卷_1-500章》这类书名本身的末字误裁掉。
  if (
    !endsWithSeparator &&
    TRAILING_VOLUME_PREFIX.test(cleaned) &&
    remainders.some((rest) =>
      /^\d|[一二三四五六七八九十百千万上中下]/.test(rest),
    )
  ) {
    cleaned = cleaned
      .replace(TRAILING_VOLUME_PREFIX, "")
      .replace(TRAILING_SEPARATORS, "");
  }
  cleaned = cleaned.trim().slice(0, 80);
  return cleaned || first;
}
