import type { FourKSourceStatus } from '@shared/types'
import { browseCategory } from './category'
import { getVodDetail } from './detail'
import { probeQuality } from './quality'

/**
 * 「4K」分类巡检。
 *
 * 采集站给「4K」分类塞什么都有：最大资源的《攻壳机动队4K》确实是 3840x2074，
 * 但《东邪西毒国语4K》只有 1920x1080；闪电、索尼的 4K 分类更是清一色 1080p。
 * 所以每隔一段时间把每个站的 4K 分类点开，取首条能播的内容读一遍 m3u8 清单，
 * 把「真 4K」的站点列出来，用户在分类页一眼就能看到哪些源值得进。
 *
 * 只做轻量请求：一次分类页 + 每站最多 3 条详情 + 每条一次 master 清单。
 */

const TTL = 6 * 60 * 60 * 1000

let cache: { at: number; list: FourKSourceStatus[] } | null = null
let inflight: Promise<FourKSourceStatus[]> | null = null

const isM3u8 = (url: string): boolean => /\.m3u8(\?|#|$)/i.test(url)

async function checkSite(
  siteKey: string,
  siteName: string,
  vods: Array<{ vod_id: string | number }>
): Promise<FourKSourceStatus | null> {
  // 4K 分类里第一条经常是 1080p 的「伪 4K」（例如《黑金村传说》），
  // 所以多取几条一起验，取分辨率最高的那条作为这个站的水平。
  const checked = await Promise.all(
    vods.slice(0, 3).map(async (vod) => {
      try {
        const detail = await getVodDetail(siteKey, String(vod.vod_id))
        const ep = detail.lines
          .flatMap((line) => line.episodes)
          .find((e) => isM3u8(e.url))
        if (!ep) return null
        const quality = await probeQuality(ep.url)
        return quality ? { quality, sample: detail.vod_name } : null
      } catch {
        // 这个片子详情拉不到就跳过，别让整轮巡检失败
        return null
      }
    })
  )

  const best = checked
    .filter((x): x is { quality: { width: number; height: number }; sample: string } => Boolean(x))
    .sort((a, b) => b.quality.height - a.quality.height || b.quality.width - a.quality.width)[0]
  if (!best) return null

  return {
    siteKey,
    siteName,
    width: best.quality.width,
    height: best.quality.height,
    real4k: best.quality.height >= 2000 || best.quality.width >= 3000,
    sample: best.sample,
    checkedAt: Date.now()
  }
}

export async function scan4kSources(force = false): Promise<FourKSourceStatus[]> {
  if (!force && cache && Date.now() - cache.at < TTL) return cache.list
  if (inflight) return inflight

  inflight = (async (): Promise<FourKSourceStatus[]> => {
    let page
    try {
      page = await browseCategory('4K', '', 1)
    } catch {
      // 没有站点带 4K 分类
      cache = { at: Date.now(), list: [] }
      return []
    }
    const list = (
      await Promise.all(
        page.results
          .filter((r) => r.ok && r.list.length)
          .map((r) => checkSite(r.siteKey, r.siteName, r.list))
      )
    ).filter((x): x is FourKSourceStatus => Boolean(x))

    list.sort(
      (a, b) =>
        Number(b.real4k) - Number(a.real4k) || b.height - a.height || b.width - a.width
    )
    cache = { at: Date.now(), list }
    return list
  })()

  try {
    return await inflight
  } finally {
    inflight = null
  }
}
