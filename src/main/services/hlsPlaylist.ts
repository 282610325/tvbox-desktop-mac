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
      duration = Number.parseFloat(line.slice(7)) || 0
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
