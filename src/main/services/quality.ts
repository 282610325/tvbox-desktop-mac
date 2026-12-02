import type { VideoQuality } from '@shared/types'
import { fetchText } from './http'

/**
 * 实测播放地址的清晰度。
 *
 * 采集站里「4K」这个名字完全不可信：最大资源的 4K 分类里，攻壳机动队是
 * 3840x2074，而《黑金村传说》只有 2542x1080；索尼/闪电的「4K」更是清一色
 * 1080p。所以只在 m3u8 的 master 清单里读 RESOLUTION，不拿片名当真。
 *
 * 只做清单请求（几百字节），不下分片；拿不到档位就返回 null，界面上不显示。
 */

const TTL = 10 * 60 * 1000
/** 缓存上限，防止长时间浏览把内存撑大 */
const MAX_ENTRIES = 500
const cache = new Map<string, { at: number; quality: VideoQuality | null }>()

/** 按高度分档。4K 用高度或宽度任一到线判断，兼容 2.35:1 这种宽度够、高度不到 2160 的片子 */
function labelOf(width: number, height: number): string | undefined {
  if (height >= 2000 || width >= 3000) return '4K'
  if (height >= 1000) return '1080P'
  if (height >= 700) return '720P'
  return undefined
}

export async function probeQuality(url: string, referer?: string): Promise<VideoQuality | null> {
  if (!/\.m3u8(\?|#|$)/i.test(url)) return null

  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < TTL) return hit.quality

  let quality: VideoQuality | null = null
  try {
    const text = await fetchText(url, {
      header: referer ? { Referer: referer } : {},
      timeout: 10
    })
    if (text.startsWith('#EXTM3U') && text.includes('#EXT-X-STREAM-INF')) {
      const all = [...text.matchAll(/RESOLUTION=(\d+)x(\d+)/gi)].map((m) => ({
        width: Number(m[1]),
        height: Number(m[2])
      }))
      const best = all.sort((a, b) => b.height - a.height || b.width - a.width)[0]
      if (best) {
        quality = { ...best, label: labelOf(best.width, best.height) }
      }
    }
  } catch {
    // 探测失败不影响播放，按「未知」处理
    quality = null
  }

  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string)
  cache.set(url, { at: Date.now(), quality })
  return quality
}
