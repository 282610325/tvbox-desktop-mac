import type {
  Episode,
  PanFile,
  PanListRequest,
  PanListResult,
  PanResolved,
  VodDetail
} from '@shared/types'
import { isAdultVod } from '../contentFilter'
import { getPanCookie } from './netdisk'
import { decodePanEpisode, decodePanVod, encodePanEpisode, PAN_SITE_KEY, PAN_SITE_NAME } from './pansou'
import { list115, resolve115 } from './p115'
import { listQuark, resolveQuark } from './quark'

/**
 * 把一条「网盘搜索」结果变成正常的详情页：展开分享里的视频文件当剧集。
 *
 * 分享的结构千奇百怪：有的是单个文件，有的是「剧名/Season 1/xx.mkv」多层目录。
 * 所以这里做一次有上限的广度遍历：最多进 8 个目录、收集 200 个视频文件，
 * 优先进入名字和片名匹配的目录，避免在一个大分享里翻太久。
 */

const VIDEO = /\.(mp4|mkv|ts|m2ts|avi|mov|wmv|flv|webm|m4v)$/i
const MAX_DIRS = 8
const MAX_EPISODES = 200

const listShare = (cookie: string, request: PanListRequest): Promise<PanListResult> =>
  request.provider === 'quark' ? listQuark(cookie, request) : list115(cookie, request)

function tokensOf(title: string): string[] {
  return title
    .split(/[\s:：·\-—_/]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2)
}

/** 目录名和片名越贴，越先展开 */
function dirScore(name: string, tokens: string[]): number {
  if (!tokens.length) return 0
  if (tokens.some((t) => name.includes(t))) return -10
  return 0
}

export async function panDetail(vodId: string): Promise<VodDetail> {
  const payload = decodePanVod(vodId)
  const title = payload.t || payload.n
  if (isAdultVod({ vod_name: title, type_name: payload.y, vod_remarks: payload.r })) {
    throw new Error('成人内容已被禁止播放')
  }

  const cookie = await getPanCookie(payload.p)
  const base: PanListRequest = {
    provider: payload.p,
    shareUrl: payload.u,
    passcode: payload.w
  }

  const root = await listShare(cookie, base)
  const episodes: Episode[] = []
  const seenDirs = new Set<string>(['0'])
  const tokens = tokensOf(title)

  const addVideos = (files: PanFile[], prefix: string): void => {
    for (const file of files) {
      if (file.isDir || !VIDEO.test(file.name)) continue
      if (episodes.length >= MAX_EPISODES) return
      const name = prefix ? `${prefix} / ${file.name}` : file.name
      episodes.push({
        name,
        url: encodePanEpisode({
          p: payload.p,
          u: payload.u,
          w: payload.w,
          f: file.id,
          n: name
        }),
        index: episodes.length
      })
    }
  }

  addVideos(root.files, '')

  const queue: Array<{ id: string; name: string; depth: number }> = root.files
    .filter((f) => f.isDir)
    .map((f) => ({ id: f.id, name: f.name, depth: 1 }))

  let visited = 0
  while (queue.length && visited < MAX_DIRS && episodes.length < MAX_EPISODES) {
    queue.sort((a, b) => dirScore(a.name, tokens) - dirScore(b.name, tokens) || a.depth - b.depth)
    const dir = queue.shift() as { id: string; name: string; depth: number }
    if (seenDirs.has(dir.id)) continue
    seenDirs.add(dir.id)
    visited += 1
    const page = await listShare(cookie, { ...base, dirId: dir.id })
    addVideos(page.files, dir.name)
    if (dir.depth < 2) {
      for (const child of page.files) {
        if (child.isDir && !seenDirs.has(child.id)) {
          queue.push({ id: child.id, name: child.name, depth: dir.depth + 1 })
        }
      }
    }
  }

  if (!episodes.length) {
    throw new Error('这个分享里没有找到视频文件（可能只有压缩包或子目录，换一条结果试试）')
  }

  episodes.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  episodes.forEach((episode, index) => {
    episode.index = index
  })

  const providerName = payload.p === '115' ? '115' : '夸克'
  return {
    vod_id: vodId,
    vod_name: title,
    vod_pic: payload.i ?? '',
    vod_remarks: payload.r ?? '',
    vod_year: '',
    vod_area: '',
    vod_actor: '',
    vod_director: '',
    type_name: payload.y ?? '',
    vod_score: '',
    siteKey: PAN_SITE_KEY,
    siteName: PAN_SITE_NAME,
    sourceId: 'pansou',
    vod_content: [
      `来自${providerName}网盘分享：${payload.u}`,
      payload.w ? `提取码：${payload.w}` : '',
      payload.n
    ]
      .filter(Boolean)
      .join('\n'),
    lines: [
      {
        name: `${providerName} · 网盘原片`,
        episodes
      }
    ]
  }
}

/** 把 `pan://...` 换成一个真正能播/能下的直链 */
export async function resolvePanPlay(
  raw: string,
  mode?: 'play' | 'download'
): Promise<PanResolved> {
  const payload = decodePanEpisode(raw)
  const cookie = await getPanCookie(payload.p)
  return payload.p === 'quark'
    ? resolveQuark(cookie, {
        provider: payload.p,
        shareUrl: payload.u,
        passcode: payload.w,
        fileId: payload.f,
        name: payload.n,
        mode
      })
    : resolve115(cookie, {
        provider: payload.p,
        shareUrl: payload.u,
        passcode: payload.w,
        fileId: payload.f,
        name: payload.n,
        mode
      })
}
