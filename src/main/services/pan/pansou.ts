import type { PanProvider, Site, Vod } from '@shared/types'
import { isAdultVod } from '../contentFilter'
import { fetchText, parseLooseJson } from '../http'
import { panStatus } from './netdisk'

/**
 * 网盘资源搜索（PanSou 协议）。
 *
 * GitHub 上那些「玩偶 / 花卷 / 4K 指南」之类需要 Spider 的 4K 源，本质都是
 * 「网盘搜索站 → 找到夸克/115 分享链接 → 用自己的账号换直链」。
 * 这里直接接 PanSou 的公开搜索接口，把结果伪装成一个虚拟站点塞进聚合搜索：
 * 搜索、详情、播放、下载都走现有的链路，不需要在本机跑 Spider。
 */

export const PAN_SITE_KEY = 'pansou'
export const PAN_SITE_NAME = '网盘资源'
const PAN_SOURCE_ID = 'pansou'

/** 公开实例；任意一个可用就行，两个一起查再合并去重 */
const ENDPOINTS = [
  'https://so.252035.xyz/api/search',
  'https://pansou.noisework.cn/api/search'
]

interface PanEntry {
  url?: string
  password?: string
  note?: string
  datetime?: string
  images?: string[]
  links?: Array<{ url?: string; password?: string }>
}

interface PanSearchPayload {
  kw: string
  res: 'merge'
  src: 'all'
  cloud_types: string[]
}

export interface PanVodPayload {
  /** 网盘类型 */
  p: PanProvider
  /** 分享链接 */
  u: string
  /** 提取码 */
  w?: string
  /** 原始备注，用来拼详情 */
  n: string
  /** 海报 */
  i?: string
  /** 卡片上的备注 */
  r?: string
  /** 清理后的片名 */
  t: string
  /** 推断的作品类型 */
  y?: string
}

export interface PanEpisodePayload {
  p: PanProvider
  u: string
  w?: string
  /** 分享里的文件 id */
  f: string
  /** 文件名 */
  n: string
}

const encode = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

export function decodePanVod(vodId: string): PanVodPayload {
  try {
    const data = JSON.parse(Buffer.from(String(vodId), 'base64url').toString('utf8')) as PanVodPayload
    if (!data?.u || (data.p !== 'quark' && data.p !== '115')) throw new Error('bad')
    return data
  } catch {
    throw new Error('网盘资源 id 已损坏')
  }
}

export function encodePanEpisode(payload: PanEpisodePayload): string {
  return `pan://${encode(payload)}`
}

export function decodePanEpisode(raw: string): PanEpisodePayload {
  const text = String(raw ?? '').replace(/^pan:\/\//i, '')
  try {
    const data = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as PanEpisodePayload
    if (!data?.f || !data?.u) throw new Error('bad')
    return data
  } catch {
    throw new Error('网盘播放地址已损坏')
  }
}

/** 蓝光原盘 / REMUX 识别：这类分享单部常在 50GB 以上，清晰度就是片源上限 */
export function isOriginalDisc(note: string): boolean {
  return /remux|原盘|uhd\s*blu-?ray|bdmv|blu-?ray\s*iso/i.test(note)
}

/** 备注里的体积：兼容 51.3GB / 106.63G / 1.2TB 这几种写法 */
function sizeGbOf(note: string): number {
  const tb = note.match(/(\d+(?:\.\d+)?)\s*TB(?![A-Za-z])/i)
  if (tb) return Number(tb[1]) * 1024
  const gb = note.match(/(\d+(?:\.\d+)?)\s*G(?:B)?(?![A-Za-z])/i)
  return gb ? Number(gb[1]) : 0
}

/** 备注里的清晰度 / 体积，用来在卡片上做标记 */
function remarkOf(note: string, provider: PanProvider): string {
  const quality = /2160|4K|UHD/i.test(note) ? '4K' : /1080/i.test(note) ? '1080P' : ''
  const size = (note.match(/\d+(?:\.\d+)?\s*(?:TB|GB|G|MB)(?![A-Za-z])/i) ?? [])[0] ?? ''
  const disc = isOriginalDisc(note) ? '原盘' : ''
  return [provider === '115' ? '115' : '夸克', disc, quality, size].filter(Boolean).join(' · ')
}

function inferType(note: string): string {
  const text = note.toLowerCase()
  if (/动漫|动画|番剧/.test(text)) return '动漫'
  if (/综艺|真人秀/.test(text)) return '综艺'
  if (/纪录|纪实/.test(text)) return '纪录片'
  if (/剧|全集|全\d+集|\d+\s*集|更新至/.test(note)) return '电视剧'
  return '电影'
}

function yearOf(note: string): string {
  return (note.match(/(?:19|20)\d{2}/) ?? [''])[0]
}

/** 从「庆余年.全46集.4K.国语中字.60.25GB【国产剧】」里抠出片名 */
export function cleanPanTitle(note: string): string {
  let title = String(note ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  title = title.replace(/^(名称|资源标题|标题)\s*[:：]\s*/, '')
  title = title.replace(/^(电视剧|电影|动漫|综艺|纪录片|国产剧|美剧|韩剧|日剧|港剧|泰剧|欧美剧)\s*[|｜·:：\-\s]+\s*/, '')
  title = title.replace(/【[^】]*】/g, ' ')
  title = title.replace(/\[[^\]]*\]/g, ' ')
  title = title.replace(/[（(](?:19|20)\d{2}[）)]/g, ' ')
  title = title.replace(/[.。]\s*全?\d+\s*[集话].*$/i, '')
  title = title.replace(
    /(2160p?|1080p?|720p?|4k|8k|h\.?26[45]|hevc|web-?dl|bluray|remux|国语|粤语|中字|中文字幕|内嵌|外挂)/gi,
    ' '
  )
  title = title.replace(/\d+(?:\.\d+)?\s*(?:GB|TB|MB)/gi, ' ')
  title = title.replace(/[|｜]/g, ' ')
  title = title.split(/[.。]/)[0]
  title = title.replace(/^[^\p{L}\p{N}]+/u, '')
  title = title.replace(/\s+/g, ' ').trim()
  return (title || String(note ?? '')).slice(0, 60)
}

function scoreOf(note: string): number {
  let score = 0
  // 原盘 / REMUX 排最前：这才是真正的 4K 画质上限
  if (isOriginalDisc(note)) score += 300
  if (/2160|4K|UHD/i.test(note)) score += 100
  if (/1080/i.test(note)) score += 30
  if (/全集|全\d+集|合集/i.test(note)) score += 20
  const size = sizeGbOf(note)
  score += Math.min(size, 300) / 10
  return score
}

function flatten(entries: PanEntry[]): Array<{ url: string; password: string }> {
  const out: Array<{ url: string; password: string }> = []
  for (const entry of entries) {
    if (entry.url) out.push({ url: entry.url, password: String(entry.password ?? '') })
    for (const link of entry.links ?? []) {
      if (link?.url) out.push({ url: link.url, password: String(link.password ?? '') })
    }
  }
  return out
}

/** 只在至少登录了一个网盘时才把虚拟站点挂进搜索 */
export async function panSiteIfReady(): Promise<Site | null> {
  const accounts = await panStatus()
  if (!accounts.some((a) => a.loggedIn)) return null
  return {
    key: PAN_SITE_KEY,
    name: PAN_SITE_NAME,
    // 借用 CMS 类型占位；搜索/详情都会先按 key 命中专属逻辑，不会走到 CMS 请求
    type: 4,
    api: 'pansou://search',
    searchable: true,
    quickSearch: true,
    filterable: false,
    playerType: 0,
    sourceId: PAN_SOURCE_ID,
    sourceName: '网盘',
    enabled: true
  }
}

async function searchEndpoint(
  endpoint: string,
  body: PanSearchPayload
): Promise<Array<{ provider: PanProvider; entry: PanEntry }>> {
  const text = await fetchText(endpoint, {
    method: 'POST',
    header: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    timeout: 18
  })
  const payload = parseLooseJson<{
    code?: number
    message?: string
    data?: { merged_by_type?: Record<string, PanEntry[]>; results?: PanEntry[] }
  }>(text)
  if (payload.code !== undefined && payload.code !== 0) {
    throw new Error(payload.message || `网盘搜索接口返回 ${payload.code}`)
  }
  const merged = payload.data?.merged_by_type ?? {}
  const out: Array<{ provider: PanProvider; entry: PanEntry }> = []
  for (const [cloud, entries] of Object.entries(merged)) {
    if (cloud !== 'quark' && cloud !== '115') continue
    if (!Array.isArray(entries)) continue
    for (const entry of entries) out.push({ provider: cloud, entry })
  }
  if (!out.length && Array.isArray(payload.data?.results)) {
    for (const entry of payload.data.results) {
      out.push({ provider: /115(cdn)?\.com\//i.test(entry.url ?? '') ? '115' : 'quark', entry })
    }
  }
  return out
}

export async function searchPan(wd: string, limit = 30): Promise<Vod[]> {
  const accounts = await panStatus()
  const cloudTypes = accounts
    .filter((a) => a.loggedIn)
    .map((a) => (a.provider === '115' ? '115' : 'quark'))
  if (!cloudTypes.length) throw new Error('请先在「网盘」页登录夸克或 115')

  const settled = await Promise.allSettled(
    ENDPOINTS.map((endpoint) =>
      searchEndpoint(endpoint, {
        kw: wd,
        res: 'merge',
        src: 'all',
        cloud_types: cloudTypes
      })
    )
  )
  const raw: Array<{ provider: PanProvider; url: string; password: string; note: string; pic: string }> = []
  const errors: string[] = []

  settled.forEach((item) => {
    if (item.status === 'rejected') {
      errors.push((item.reason as Error)?.message ?? '网盘搜索失败')
      return
    }
    for (const { provider, entry } of item.value) {
      const note = String(entry.note ?? '').trim()
      if (!note) continue
      const links = flatten([entry])
      for (const link of links) {
        raw.push({
          provider,
          url: link.url,
          password: link.password,
          note,
          pic: String(entry.images?.[0] ?? '')
        })
      }
    }
  })

  if (!raw.length && errors.length === ENDPOINTS.length) {
    throw new Error(errors[0] || '网盘搜索失败')
  }

  // 同一个分享链接只留一条，按清晰度 / 体积排序
  const seen = new Set<string>()
  const picked: typeof raw = []
  for (const item of raw.sort((a, b) => scoreOf(b.note) - scoreOf(a.note))) {
    const key = item.url.split('?')[0]
    if (seen.has(key)) continue
    seen.add(key)
    picked.push(item)
    if (picked.length >= limit) break
  }

  return picked
    .map((item): Vod => {
      const title = cleanPanTitle(item.note)
      const remarks = remarkOf(item.note, item.provider)
      const typeName = inferType(item.note)
      const payload: PanVodPayload = {
        p: item.provider,
        u: item.url,
        w: item.password || undefined,
        n: item.note,
        i: item.pic || undefined,
        r: remarks,
        t: title,
        y: typeName
      }
      return {
        vod_id: encode(payload),
        vod_name: title,
        vod_pic: item.pic,
        vod_remarks: remarks,
        vod_year: yearOf(item.note),
        vod_area: '',
        vod_actor: '',
        vod_director: '',
        type_name: typeName,
        vod_score: '',
        siteKey: PAN_SITE_KEY,
        siteName: PAN_SITE_NAME,
        sourceId: PAN_SOURCE_ID
      }
    })
    .filter((vod) => !isAdultVod(vod))
}
