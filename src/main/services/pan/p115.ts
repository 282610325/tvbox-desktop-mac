import type {
  PanFile,
  PanListRequest,
  PanListResult,
  PanResolved,
  PanResolveRequest
} from '@shared/types'
import { DEFAULT_UA, fetchText, parseLooseJson } from '../http'
import { decode115, encode115, generateKey } from './m115'
import { panProxyUrl } from './proxy'

/**
 * 115 网盘分享解析。
 *
 * 115 的分享列表接口能匿名看，但取直链必须登录；请求体要走 m115 编码。
 * 直链从 CDN 拿，带时效，播放/下载前现换。
 */

/** 取直链的 proapi 只认 115 客户端 UA */
const UA_CLIENT = 'Mozilla/5.0 115Browser/27.0.5.7'
const SNAP = 'https://115cdn.com/webapi/share/snap'
const DOWNURL = 'https://proapi.115.com/app/share/downurl'

function shareReferer(code: string, passcode: string): string {
  return `https://115cdn.com/s/${code}?password=${encodeURIComponent(passcode)}&`
}

function headers(
  cookie: string,
  referer: string,
  userAgent = DEFAULT_UA
): Record<string, string> {
  return {
    'User-Agent': userAgent,
    Accept: 'application/json, text/plain, */*',
    Referer: referer,
    Cookie: cookie
  }
}

function checkState(body: Record<string, unknown>): void {
  if (body.state === false || body.state === 0 || body.state === 'false') {
    const message = String(body.error ?? body.msg ?? body.message ?? '').trim()
    throw new Error(message || '115 接口拒绝了这次请求')
  }
}

export function parse115Share(input: string): { code: string; passcode: string } {
  const text = String(input ?? '').trim()
  if (!text) throw new Error('请填写 115 分享链接')
  let uri: URL
  try {
    uri = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    throw new Error('分享链接格式不对')
  }
  const match = /\/s\/([A-Za-z0-9]+)/.exec(uri.pathname)
  if (!match) throw new Error('不是 115 分享链接（应形如 115.com/s/xxxx）')
  return {
    code: match[1],
    passcode: uri.searchParams.get('password') ?? uri.searchParams.get('pwd') ?? ''
  }
}

interface ShareItem {
  fid?: string
  cid?: string | number
  n?: string
  s?: number | string
  fc?: number | string
}

export async function list115(cookie: string, req: PanListRequest): Promise<PanListResult> {
  const parsed = parse115Share(req.shareUrl)
  const passcode = String(req.passcode ?? '').trim() || parsed.passcode
  const dirId = String(req.dirId ?? '') || '0'
  const query = new URLSearchParams({
    share_code: parsed.code,
    receive_code: passcode,
    cid: dirId,
    limit: '100',
    asc: '0',
    offset: '0',
    format: 'json'
  })

  let text: string
  try {
    text = await fetchText(`${SNAP}?${query.toString()}`, {
      header: headers(cookie, shareReferer(parsed.code, passcode)),
      timeout: 20
    })
  } catch (err) {
    const message = (err as Error).message
    if (/HTTP 401|HTTP 403/.test(message)) {
      throw new Error('115 登录已失效，请到「网盘」页重新登录')
    }
    throw err
  }

  const body = parseLooseJson<Record<string, unknown>>(text)
  checkState(body)
  const data = (body.data ?? {}) as { list?: ShareItem[]; count?: number }
  const list = Array.isArray(data.list) ? data.list : []
  const files: PanFile[] = []
  for (const item of list) {
    const isDir = Number(item.fc) === 0
    const id = String(isDir ? item.cid ?? '' : item.fid ?? '')
    if (!id) continue
    files.push({
      id,
      name: String(item.n ?? id),
      size: Number(item.s) || 0,
      isDir
    })
  }
  return { provider: '115', dirId, files }
}

export async function resolve115(
  cookie: string,
  req: PanResolveRequest
): Promise<PanResolved> {
  const parsed = parse115Share(req.shareUrl)
  const passcode = String(req.passcode ?? '').trim() || parsed.passcode
  const fileId = String(req.fileId ?? '')
  if (!fileId) throw new Error('没有选中文件')

  const payload = JSON.stringify({
    share_code: parsed.code,
    receive_code: passcode,
    file_id: fileId
  })
  const key = generateKey()
  const form = new URLSearchParams({ data: encode115(payload, key) })
  const seconds = Math.floor(Date.now() / 1000)

  let text: string
  try {
    text = await fetchText(`${DOWNURL}?t=${seconds}`, {
      method: 'POST',
      header: {
        ...headers(cookie, shareReferer(parsed.code, passcode), UA_CLIENT),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json;charset=UTF-8'
      },
      body: form,
      timeout: 20
    })
  } catch (err) {
    const message = (err as Error).message
    if (/HTTP 401|HTTP 403/.test(message)) {
      throw new Error('115 登录已失效，请到「网盘」页重新登录')
    }
    throw err
  }

  const body = parseLooseJson<Record<string, unknown>>(text)
  checkState(body)
  const encoded = String(body.data ?? '')
  if (!encoded) throw new Error('115 没有返回下载信息')

  let info: {
    file_name?: string
    url?: { url?: string } | string
  }
  try {
    info = JSON.parse(decode115(encoded, key)) as typeof info
  } catch {
    throw new Error('115 返回内容解析失败')
  }
  const url = typeof info.url === 'string' ? info.url : info.url?.url
  if (!url) throw new Error('115 没有返回直链，可能需要会员或转存后再播')

  return {
    url: await panProxyUrl('115', url),
    name: String(info.file_name ?? '网盘视频'),
    referer: shareReferer(parsed.code, passcode),
    hls: /\.m3u8(\?|#|$)/i.test(url)
  }
}
