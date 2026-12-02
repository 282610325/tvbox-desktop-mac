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
 * 识别中插广告段。
 *
 * 采集站常见做法：正片播到一半时插入一小段广告，前后用
 * `#EXT-X-DISCONTINUITY` 包起来。这类段通常只有十几秒到一两分钟，
 * 夹在两条更长的正片段之间。
 *
 * 只跳过「不是第一段、也不是最后一段」且时长 < 2 分钟的段；
 * 首尾段不动，避免把正片开头或结尾误判成广告。
 */
function middleAdSegments(lines: string[]): Set<number> {
  const periods: Array<{ start: number; end: number; dur: number }> = []
  let started = false
  let segIndex = 0
  let duration = 0
  let periodStart = 0
  let periodDur = 0

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      if (started) {
        periods.push({ start: periodStart, end: segIndex, dur: periodDur })
        periodStart = segIndex
        periodDur = 0
      }
      continue
    }
    if (line.startsWith('#EXTINF')) {
      duration = parseExtinfDuration(line)
      continue
    }
    if (line.startsWith('#')) continue
    segIndex += 1
    periodDur += duration
    duration = 0
    started = true
  }
  if (started) periods.push({ start: periodStart, end: segIndex, dur: periodDur })

  const drop = new Set<number>()
  for (let i = 1; i < periods.length - 1; i += 1) {
    if (periods[i].dur > 0 && periods[i].dur < 120) {
      for (let s = periods[i].start; s < periods[i].end; s += 1) drop.add(s)
    }
  }
  return drop
}

/**
 * 改写播放列表并去掉广告分片。
 *
 * 主列表（多码率）只改写 URI，具体的广告过滤在每一路子清单里做；
 * 媒体列表按三种规则丢弃片段：
 *   1. `#EXT-X-CUE-OUT` 到 `#EXT-X-CUE-IN` 之间的分片；
 *   2. URL 明显是广告的（/ad/、promo 等）；
 *   3. 夹在两条长正片段之间、由 DISCONTINUITY 包住的短段（中插广告）。
 * 被丢弃分片前面的 EXTINF / KEY 等标签会一起丢掉，避免清单结构错位。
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
  let segIndex = 0
  const adSegments = middleAdSegments(lines)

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
    const index = segIndex
    segIndex += 1
    if (inAdBreak || isAdUri(url) || adSegments.has(index)) {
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
