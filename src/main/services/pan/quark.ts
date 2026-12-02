import type {
  PanFile,
  PanListRequest,
  PanListResult,
  PanResolved,
  PanResolveRequest
} from '@shared/types'
import { DEFAULT_UA, decodeResponse, parseLooseJson, request } from '../http'
import { getPanCookie, mergePanCookies } from './netdisk'
import { panProxyUrl } from './proxy'

/**
 * 夸克网盘分享解析。
 *
 * 只做三件事：换分享 stoken、列分享目录、把单个文件换成 CDN 直链。
 * 直链带签名，几小时后过期，所以每次播放/下载前现换。
 * 账号 Cookie 由网盘页登录后保存在本机，这里只接收明文参数，不落盘。
 */

const BASE = 'https://drive.quark.cn/1/clouddrive'
const REFERER = 'https://pan.quark.cn/'

interface QuarkSession {
  pwdId: string
  passcode: string
  shareId: string
  stoken: string
  at: number
}

const sessionCache = new Map<string, QuarkSession>()
/** fid -> share_fid_token，转存/取链时有些分享要求带上 */
const tokenCache = new Map<string, string>()
const SESSION_TTL = 10 * 60 * 1000

function headers(cookie: string): Record<string, string> {
  return {
    'User-Agent': DEFAULT_UA,
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    Origin: 'https://pan.quark.cn',
    Referer: REFERER,
    Cookie: cookie
  }
}

function unwrap<T>(text: string): T {
  const body = parseLooseJson<Record<string, unknown>>(text)
  const status = Number(body.status ?? body.code ?? 200)
  if (status !== 200 && status !== 0) {
    const message = String(body.message ?? body.error ?? '').trim()
    throw new Error(message || `夸克接口返回 ${status}`)
  }
  return (body.data ?? body) as T
}

async function qRequest<T>(
  path: string,
  cookie: string,
  params: Record<string, string>,
  body?: unknown
): Promise<T> {
  // 夸克每次响应都可能刷新 __puus，CDN 只认最新值，所以每次都用本地最新凭证
  const liveCookie = await getPanCookie('quark').catch(() => cookie)
  const query = new URLSearchParams({ pr: 'ucpro', fr: 'pc', ...params })
  const res = await request(`${BASE}${path}?${query.toString()}`, {
    method: body === undefined ? 'GET' : 'POST',
    header: headers(liveCookie),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    timeout: 20,
    // 4xx 也要读响应体：夸克把「提取码错误 / 分享已失效」放在 JSON 里
    allowHttpError: true
  })
  await mergePanCookies('quark', res.setCookie)
  const text = decodeResponse(res)

  if (res.status >= 400) {
    let message = ''
    try {
      const parsed = parseLooseJson<Record<string, unknown>>(text)
      message = String(parsed.message ?? parsed.error ?? '').trim()
    } catch {
      // 不是 JSON 就按状态码给个兜底提示
    }
    if (res.status === 404) throw new Error('分享链接已失效（夸克返回 404）')
    if (res.status === 401 || res.status === 403) {
      if (/登录|token|auth|账号/i.test(message)) {
        throw new Error('夸克登录已失效，请到「网盘」页重新登录')
      }
      throw new Error(message || `夸克拒绝了请求（HTTP ${res.status}）`)
    }
    throw new Error(message || `夸克接口返回 HTTP ${res.status}`)
  }

  return unwrap<T>(text)
}

export function parseQuarkShare(input: string): { pwdId: string; passcode: string } {
  const text = String(input ?? '').trim()
  if (!text) throw new Error('请填写夸克分享链接')
  let uri: URL
  try {
    uri = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    throw new Error('分享链接格式不对')
  }
  const match = /\/s\/([A-Za-z0-9]+)/.exec(uri.pathname)
  if (!match) throw new Error('不是夸克分享链接（应形如 pan.quark.cn/s/xxxx）')
  return {
    pwdId: match[1],
    passcode: uri.searchParams.get('pwd') ?? uri.searchParams.get('pwd_code') ?? ''
  }
}

async function getSession(
  cookie: string,
  pwdId: string,
  passcode: string
): Promise<QuarkSession> {
  const key = `${pwdId}|${passcode}`
  const hit = sessionCache.get(key)
  if (hit && Date.now() - hit.at < SESSION_TTL) return hit

  const data = await qRequest<{ stoken?: string; share_id?: string }>(
    '/share/sharepage/token',
    cookie,
    { uc_param_str: '' },
    { pwd_id: pwdId, passcode }
  )
  const stoken = String(data.stoken ?? '')
  if (!stoken) throw new Error('分享链接已失效或提取码错误')
  const session: QuarkSession = {
    pwdId,
    passcode,
    shareId: String(data.share_id ?? pwdId),
    stoken,
    at: Date.now()
  }
  sessionCache.set(key, session)
  return session
}

interface QuarkFile {
  fid?: string
  file_name?: string
  size?: number | string
  dir?: boolean
  file_type?: string | number
  share_fid_token?: string
}

export async function listQuark(cookie: string, req: PanListRequest): Promise<PanListResult> {
  const parsed = parseQuarkShare(req.shareUrl)
  const passcode = String(req.passcode ?? '').trim() || parsed.passcode
  const session = await getSession(cookie, parsed.pwdId, passcode)
  const dirId = String(req.dirId ?? '') || '0'
  const files: PanFile[] = []
  let total = -1
  let page = 1

  while (total < 0 || files.length < total) {
    const data = await qRequest<{
      list?: QuarkFile[]
    }>('/share/sharepage/detail', cookie, {
      pwd_id: session.pwdId,
      stoken: session.stoken,
      pdir_fid: dirId,
      force: '0',
      _page: String(page),
      _size: '100',
      _fetch_banner: '0',
      _fetch_share: '0',
      _fetch_total: '1',
      _sort: 'file_type:asc,file_name:asc',
      ver: '2'
    })
    const list = Array.isArray(data.list) ? data.list : []
    for (const item of list) {
      const fid = String(item.fid ?? '')
      if (!fid) continue
      if (item.share_fid_token) tokenCache.set(`${session.pwdId}:${fid}`, item.share_fid_token)
      files.push({
        id: fid,
        name: String(item.file_name ?? fid),
        size: Number(item.size) || 0,
        isDir: item.dir === true || item.file_type === 'folder'
      })
    }
    if (list.length < 100) break
    page += 1
    if (page > 50) break
  }

  return { provider: 'quark', dirId, files }
}

interface QuarkDownload {
  download_url?: string
  file_name?: string
  fid?: string
  /** true = 换出来的是 m3u8 转码流 */
  hls?: boolean
}

async function waitTask(cookie: string, taskId: string): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const data = await qRequest<{ status?: number; message?: string }>('/task', cookie, {
      uc_param_str: '',
      task_id: taskId,
      retry_index: String(i)
    })
    const status = Number(data.status ?? -1)
    if (status === 2) return
    if (status === 3) throw new Error(data.message || '转存到自己网盘失败，可能空间不足')
  }
  throw new Error('转存任务超时，请稍后重试')
}

/**
 * 夸克的分享直链接口在 2026 年已经对大多数分享返回 404，只能先转存到自己网盘，
 * 再从个人网盘的 /file/download 取链。这里做的是「按文件名在根目录找刚保存的文件」，
 * 之前已经转存过的同名文件也能直接复用。
 */
async function saveAndDownload(
  cookie: string,
  session: QuarkSession,
  fileId: string,
  fileName: string,
  mode?: 'play' | 'download'
): Promise<QuarkDownload> {
  const token = tokenCache.get(`${session.pwdId}:${fileId}`)
  if (!token) throw new Error('缺少分享文件令牌，请重新打开详情页再播放')

  const saved = await qRequest<{ task_id?: string }>(
    '/share/sharepage/save',
    cookie,
    { uc_param_str: '', app: 'clouddrive' },
    {
      fid_list: [fileId],
      fid_token_list: [token],
      to_pdir_fid: '0',
      pwd_id: session.pwdId,
      stoken: session.stoken,
      pdir_fid: '0',
      pdir_save_all: false,
      exclude_fids: [],
      scene: 'link'
    }
  ).catch((err: Error) => {
    throw new Error(`转存到自己网盘失败：${err.message}`)
  })
  const taskId = String(saved.task_id ?? '')
  if (taskId) await waitTask(cookie, taskId)

  const listing = await qRequest<{
    list?: Array<{ fid?: string; file_name?: string }>
  }>('/file/sort', cookie, {
    uc_param_str: '',
    pdir_fid: '0',
    _page: '1',
    _size: '200',
    _sort: 'created_at:desc',
    _fetch_total: '0'
  })

  const files = listing.list ?? []
  const base = fileName.replace(/^.*\s\/\s/, '').replace(/\.[^.]+$/, '')
  const target =
    files.find((f) => f.file_name === fileName) ??
    files.find((f) => f.file_name && base && (f.file_name.includes(base) || base.includes(f.file_name))) ??
    null
  if (!target?.fid) throw new Error('转存成功，但没能在网盘根目录找到这个文件')

  let downloadError: Error | null = null
  try {
    const dl = await qRequest<QuarkDownload[] | { list?: QuarkDownload[] }>(
      '/file/download',
      cookie,
      { uc_param_str: '' },
      { fids: [target.fid] }
    )
    const list = Array.isArray(dl) ? dl : Array.isArray(dl.list) ? dl.list : []
    const hit = list.find((item) => item.download_url)
    if (hit?.download_url) {
      return { ...hit, file_name: target.file_name, hls: /\.m3u8(\?|#|$)/i.test(hit.download_url) }
    }
    downloadError = new Error('转存后仍没有拿到直链')
  } catch (err) {
    downloadError = err as Error
  }

  // 下载只认原片：转码流是 1080p 左右的压缩版，下下来也不是 4K
  if (mode === 'download') {
    throw new Error(
      `夸克没有返回原片直链（${downloadError.message}）。免费账号下载大文件受限，开通会员后再试；在线播放仍可用转码流`
    )
  }

  // 免费账号下载大文件会被限额（download file size limit），但转码播放通常还能用
  try {
    const play = await playableUrl(cookie, target.fid)
    return { download_url: play.url, file_name: target.file_name, hls: play.playlist }
  } catch (playError) {
    throw new Error(
      `取直链失败：${downloadError.message}；播放地址也不可用：${(playError as Error).message}`
    )
  }
}

interface QuarkPlayItem {
  resolution?: string
  accessable?: boolean
  video_info?: {
    url?: string
    size?: number
    format?: string
    file_format?: string
  }
}

/**
 * 免费账号不能直接下载大文件（`download file size limit`），但可以播放转码流。
 * `/file/v2/play` 会返回一组可播放的清晰度，挑账号能访问的最高一档。
 * 注意：返回的可能是 m3u8，播放走 hls.js，下载会下载这条转码流而不是原片。
 */
async function playableUrl(
  cookie: string,
  fid: string
): Promise<{ url: string; playlist: boolean }> {
  const data = await qRequest<{ video_list?: QuarkPlayItem[] }>(
    '/file/v2/play',
    cookie,
    { uc_param_str: '' },
    { fid, resolutions: 'normal,low,high,super,2k,4k', supports: 'fmp4,m3u8' }
  )
  const ranks = ['4k', '2k', 'super', 'high', 'normal', 'low']
  const items = (data.video_list ?? [])
    .filter((item) => item.accessable !== false && item.video_info?.url)
    .map((item) => {
      const url = String(item.video_info?.url)
      const format = String(item.video_info?.format ?? item.video_info?.file_format ?? '')
      return {
        url,
        rank: ranks.indexOf(item.resolution ?? ''),
        playlist: /m3u8/i.test(format) || /\.m3u8(\?|#|$)/i.test(url)
      }
    })
    .sort((a, b) => (a.rank < 0 ? ranks.length : a.rank) - (b.rank < 0 ? ranks.length : b.rank))
  if (!items.length) throw new Error('当前账号没有可播放的清晰度')
  return { url: items[0].url, playlist: items[0].playlist }
}

export async function resolveQuark(
  cookie: string,
  req: PanResolveRequest
): Promise<PanResolved> {
  const parsed = parseQuarkShare(req.shareUrl)
  const passcode = String(req.passcode ?? '').trim() || parsed.passcode
  const session = await getSession(cookie, parsed.pwdId, passcode)
  const fileId = String(req.fileId ?? '')
  if (!fileId) throw new Error('没有选中文件')

  const token = tokenCache.get(`${session.pwdId}:${fileId}`)
  // 先试分享直链；不同客户端版本对字段名有过调整，两个都试一次
  const bodies = [
    {
      fid_list: [fileId],
      ...(token ? { fid_token_list: [token] } : {}),
      pwd_id: session.pwdId,
      share_id: session.shareId,
      passcode
    },
    {
      fids: [fileId],
      pwd_id: session.pwdId,
      share_id: session.shareId,
      passcode
    }
  ]

  for (const body of bodies) {
    try {
      const data = await qRequest<QuarkDownload[] | { list?: QuarkDownload[] }>(
        '/share/sharepage/download',
        cookie,
        { uc_param_str: '' },
        body
      )
      const list = Array.isArray(data) ? data : Array.isArray(data.list) ? data.list : []
      const hit = list.find((item) => item.download_url)
      if (hit?.download_url) {
        return {
          url: await panProxyUrl('quark', hit.download_url),
          name: String(hit.file_name ?? '网盘视频'),
          referer: REFERER,
          hls: /\.m3u8(\?|#|$)/i.test(hit.download_url)
        }
      }
    } catch {
      // 分享直链不可用时走下面的转存兜底
    }
  }

  const downloaded = await saveAndDownload(
    cookie,
    session,
    fileId,
    String(req.name ?? ''),
    req.mode
  )
  return {
    url: await panProxyUrl('quark', String(downloaded.download_url)),
    name: String(downloaded.file_name ?? req.name ?? '网盘视频'),
    referer: REFERER,
    hls: Boolean(downloaded.hls)
  }
}
