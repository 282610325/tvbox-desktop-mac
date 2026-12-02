/**
 * HLS 播放列表解析（纯函数，方便单测）。
 *
 * 广告分片识别：
 * 1. `#EXT-X-CUE-OUT` 到 `#EXT-X-CUE-IN` 之间的分片（SCTE-35 广告插入）；
 * 2. URL 路径/查询里出现独立的 ad / ads / promo / sponsor 等单词；
 * 3. 命中常见广告域名（doubleclick、imasdk 等）。
 *
 * 同时解析 `#EXT-X-KEY`，支持 AES-128 加密流：
 * - 记录每段使用的 key URI 与 IV（没有 IV 时按媒体序列号生成）；
 * - KEYFORMAT 不是 identity 的（DRM）会在下载时被拒绝。
 */

export interface SegmentKey {
  uri: string
  /** 0x 开头的十六进制 IV；不写则用分片序列号 */
  iv?: string
  format?: string
}

export interface Segment {
  url: string
  duration: number
  ad: boolean
  /** 媒体序列号（EXT-X-MEDIA-SEQUENCE + 序号），用于推导默认 IV */
  seq: number
  key?: SegmentKey
}

const AD_URI =
  /(^|[/._-])(ad|ads|advert|advertisement|promo|sponsor|preroll|midroll|commercial)([/._-]|$)/i
const AD_HOST =
  /(doubleclick|googlesyndication|googleadservices|imasdk|adservice|moatads|scorecardresearch|adnxs|taboola|outbrain)/i

export function absolutize(base: string, uri: string): string {
  try {
    return new URL(uri, base).toString()
  } catch {
    return uri
  }
}

/** `#EXTINF:4.171,` → 4.171（冒号位置不能写死，部分清单是 `#EXTINF:4.171,title`） */
function parseExtinfDuration(line: string): number {
  const at = line.indexOf(':')
  if (at < 0) return 0
  return Number.parseFloat(line.slice(at + 1)) || 0
}

export function isAdUri(url: string): boolean {
  try {
    const parsed = new URL(url)
    return AD_HOST.test(parsed.host) || AD_URI.test(parsed.pathname) || AD_URI.test(parsed.search)
  } catch {
    return AD_URI.test(url)
  }
}

/** 解析 `#EXT-X-KEY` 行；METHOD=NONE 返回 null */
function parseKey(line: string, base: string): SegmentKey | null {
  const method = /METHOD=([A-Za-z0-9-]+)/i.exec(line)?.[1]?.toUpperCase()
  if (!method || method === 'NONE') return null
  const uri = /URI="([^"]+)"/i.exec(line)?.[1]
  if (!uri) return null
  const iv = /IV=0x([0-9A-Fa-f]+)/i.exec(line)?.[1]
  const format = /KEYFORMAT="([^"]+)"/i.exec(line)?.[1]
  return {
    uri: absolutize(base, uri),
    iv: iv ? iv.padStart(32, '0').slice(0, 32) : undefined,
    format
  }
}

/** 解析媒体播放列表，返回分片列表与是否加密 */
export function parseMediaPlaylist(
  text: string,
  base: string
): { segments: Segment[]; encrypted: boolean } {
  const lines = text.split(/\r?\n/)
  const segments: Segment[] = []
  let duration = 0
  let inAdBreak = false
  let currentKey: SegmentKey | null = null
  let sequence = 0

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE')) {
      sequence = Number(line.split(':')[1]) || 0
      continue
    }
    if (line.startsWith('#EXT-X-CUE-OUT')) {
      inAdBreak = true
      continue
    }
    if (line.startsWith('#EXT-X-CUE-IN')) {
      inAdBreak = false
      continue
    }
    if (line.startsWith('#EXT-X-KEY')) {
      currentKey = parseKey(line, base)
      continue
    }
    if (line.startsWith('#EXTINF')) {
      duration = parseExtinfDuration(line)
      continue
    }
    if (line.startsWith('#')) continue

    const url = absolutize(base, line)
    segments.push({
      url,
      duration,
      ad: inAdBreak || isAdUri(url),
      seq: sequence,
      key: currentKey ?? undefined
    })
    duration = 0
    sequence += 1
  }
  return { segments, encrypted: segments.some((s) => Boolean(s.key)) }
}

/** 主播放列表：挑分辨率最高（同分辨率再比码率）的一路 */
export function pickVariant(text: string, base: string): string | null {
  const lines = text.split(/\r?\n/)
  let best: { score: number; url: string } | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue
    const bandwidth = Number(/BANDWIDTH=(\d+)/i.exec(line)?.[1] ?? 0)
    const height = Number(/RESOLUTION=\d+x(\d+)/i.exec(line)?.[1] ?? 0)
    let j = i + 1
    while (j < lines.length && (lines[j].startsWith('#') || !lines[j].trim())) j++
    if (j >= lines.length) break
    const url = absolutize(base, lines[j].trim())
    const score = height * 1e9 + bandwidth
    if (!best || score > best.score) best = { score, url }
  }
  return best?.url ?? null
}

/** 把标签里的 URI="..."（KEY / MAP / MEDIA / I-FRAME 等）改写成中转地址 */
function rewriteUriAttributes(line: string, base: string, wrap: (url: string) => string): string {
  return line.replace(/URI="([^"]+)"/g, (_match, uri: string) => {
    try {
      return `URI="${wrap(absolutize(base, uri))}"`
    } catch {
      return `URI="${uri}"`
    }
  })
}

/**
 * 识别「前贴广告块」的结束时间。
 *
 * 很多采集站把广告直接拼在正片前面，没有 CUE 标记、文件名也是随机串，
 * 只能靠 `#EXT-X-DISCONTINUITY` 分段和时长特征判断：
 *   · 清单开头就是 DISCONTINUITY；
 *   · 第一段时长在 1–8 分钟之间（典型前贴广告）；
 *   · 广告后面常跟一段 < 45 秒的台标 / 预告，一起跳过。
 * 不满足这些特征就返回 0，宁可少跳也不误伤正片。
 */
function leadingAdEnd(lines: string[]): number {
  let initialDisc = false
  let started = false
  let time = 0
  let duration = 0
  let periodStart = 0
  const periods: Array<{ start: number; end: number }> = []

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      if (!started) {
        initialDisc = true
      } else {
        periods.push({ start: periodStart, end: time })
        periodStart = time
      }
      continue
    }
    if (line.startsWith('#EXTINF')) {
      duration = parseExtinfDuration(line)
      continue
    }
    if (line.startsWith('#')) continue
    time += duration
    duration = 0
    started = true
  }
  if (started) periods.push({ start: periodStart, end: time })
  if (!initialDisc || periods.length < 2) return 0

  const firstDur = periods[0].end - periods[0].start
  if (firstDur < 60 || firstDur > 480) return 0

  let cut = periods[0].end
  for (let i = 1; i < periods.length; i += 1) {
    const dur = periods[i].end - periods[i].start
    if (dur > 45) break
    cut = periods[i].end
  }
  return cut
}

/**
 * 改写播放列表并去掉广告分片。
 *
 * 主列表（多码率）只改写 URI，具体的广告过滤在每一路子清单里做；
 * 媒体列表按 EXT-X-CUE-OUT/IN 和广告分片规则丢弃片段，同时丢掉它们前面的
 * EXTINF / KEY 等标签，避免清单结构错位。开头整块拼接的广告则按
 * DISCONTINUITY 分段的时长特征识别（见 leadingAdEnd）。
 *
 * `wrap` 负责把上游地址换成中转地址（播放器请求时由中转补 Referer / UA）。
 * 全部片段都被判成广告时返回原文，避免播放器拿到空清单。
 */
export function rewritePlaylist(
  text: string,
  base: string,
  wrap: (url: string) => string
): { text: string; ads: number } {
  const lines = text.split(/\r?\n/)
  const isMaster = lines.some((line) => line.trim().startsWith('#EXT-X-STREAM-INF'))

  if (isMaster) {
    const out = lines.map((line) => {
      const trimmed = line.trim()
      if (!trimmed) return line
      if (trimmed.startsWith('#')) return rewriteUriAttributes(line, base, wrap)
      try {
        return wrap(absolutize(base, trimmed))
      } catch {
        return line
      }
    })
    return { text: out.join('\n'), ads: 0 }
  }

  const out: string[] = []
  /** 当前分片之前累积的标签：分片被判定成广告时一起丢掉 */
  let pending: string[] = []
  let inAdBreak = false
  let ads = 0
  let kept = 0
  /** 前贴广告块的结束时间（秒），0 表示没识别出来 */
  const cut = leadingAdEnd(lines)
  let time = 0
  let duration = 0

  const flush = (): void => {
    for (const tag of pending) out.push(rewriteUriAttributes(tag, base, wrap))
    pending = []
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-CUE-OUT')) {
      inAdBreak = true
      continue
    }
    if (line.startsWith('#EXT-X-CUE-IN')) {
      inAdBreak = false
      continue
    }
    if (line.startsWith('#')) {
      if (line.startsWith('#EXTINF')) {
        duration = parseExtinfDuration(line)
      }
      // 分片级标签跟着分片走；全局标签直接输出
      if (
        /^#EXTINF/i.test(line) ||
        /^#EXT-X-(KEY|MAP|SESSION-KEY|BYTERANGE|DISCONTINUITY|PROGRAM-DATE-TIME|GAP)/i.test(line)
      ) {
        pending.push(line)
      } else {
        out.push(line)
      }
      continue
    }

    const url = absolutize(base, line)
    time += duration
    duration = 0
    if (inAdBreak || isAdUri(url) || (cut > 0 && time <= cut + 0.01)) {
      ads += 1
      pending = []
      continue
    }
    flush()
    out.push(wrap(url))
    kept += 1
  }
  flush()

  if (!kept) return { text, ads: 0 }
  return { text: out.join('\n'), ads }
}
