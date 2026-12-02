import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { DEFAULT_UA } from './http'
import { rewritePlaylist } from './hlsPlaylist'

/**
 * 在线播放的 HLS 广告过滤中转。
 *
 * 采集站的 m3u8 里经常插广告分片（SCTE-35 的 CUE-OUT/IN，或 /ad/ 这类地址）。
 * 播放器本身没法改清单，所以在主进程起一个只监听 127.0.0.1 的小服务：
 *   · 拉取 m3u8 后交给 rewritePlaylist 去掉广告分片；
 *   · 把所有分片、密钥地址也改写成中转地址，补上 Referer / UA；
 *   · 主列表（多码率）只改写 URI，子清单请求回来时再过滤。
 *
 * 地址带随机 token，并且禁止访问本机和内网地址，避免变成通用代理。
 */

const TOKEN = randomBytes(10).toString('hex')
const PRIVATE_HOST =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|\[?fe80:|\[?fc|\[?fd)/i

let server: Server | null = null
let port = 0
let starting: Promise<number> | null = null

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.local')) return true
  return PRIVATE_HOST.test(host)
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function toProxyUrl(upstream: string, referer?: string): string {
  const suffix = referer ? `?r=${encode(referer)}` : ''
  return `http://127.0.0.1:${port}/hls/${TOKEN}/${encode(upstream)}${suffix}`
}

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range,If-Range,Accept,Origin',
    'Access-Control-Expose-Headers': 'Content-Length,Content-Range,Accept-Ranges',
    'Cache-Control': 'no-store'
  }
}

function playlistLooksLike(text: string): boolean {
  return text.trimStart().startsWith('#EXTM3U')
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const fail = (status: number, text: string): void => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...corsHeaders() })
    res.end(text)
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders())
    res.end()
    return
  }

  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const parts = url.pathname.split('/').filter(Boolean)
    // ['hls', token, base64(upstream)]
    if (parts[0] !== 'hls' || parts[1] !== TOKEN || parts.length < 3) {
      fail(403, 'forbidden')
      return
    }

    let upstream: string
    try {
      upstream = Buffer.from(parts[2], 'base64url').toString('utf8')
    } catch {
      fail(400, 'bad url')
      return
    }

    let target: URL
    try {
      target = new URL(upstream)
    } catch {
      fail(400, 'bad url')
      return
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      fail(403, 'scheme not allowed')
      return
    }
    if (isPrivateHost(target.hostname)) {
      fail(403, 'host not allowed')
      return
    }

    const refererRaw = url.searchParams.get('r')
    const referer = refererRaw ? Buffer.from(refererRaw, 'base64url').toString('utf8') : ''

    const headers: Record<string, string> = { 'User-Agent': DEFAULT_UA }
    if (referer) {
      headers.Referer = referer
      try {
        headers.Origin = new URL(referer).origin
      } catch {
        // Referer 不是合法地址就只带原样
      }
    }
    const range = req.headers['range']
    if (range) headers.Range = String(range)
    const ifRange = req.headers['if-range']
    if (ifRange) headers['If-Range'] = String(ifRange)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)
    let upstreamRes: Response
    try {
      upstreamRes = await fetch(upstream, { headers, redirect: 'follow', signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }

    // 重定向到内网地址时拒绝，防止被上游当成跳板
    try {
      if (isPrivateHost(new URL(upstreamRes.url).hostname)) {
        fail(403, 'host not allowed')
        return
      }
    } catch {
      // 忽略解析失败
    }

    const contentType = upstreamRes.headers.get('content-type') ?? ''
    const length = Number(upstreamRes.headers.get('content-length') ?? 0)
    const playlistByUrl = /\.m3u8(\?|#|$)/i.test(upstream)
    const playlistByType = /mpegurl|x-mpegURL/i.test(contentType)
    const textish = /^(text\/|application\/(vnd\.apple\.mpegurl|json|xml))/i.test(contentType)
    const maybeText =
      upstreamRes.ok && (playlistByUrl || playlistByType || textish || (length > 0 && length < 8_000_000))

    if (maybeText) {
      // 先按字节读出来再判断：短小的二进制分片（无 content-type 的 .ts）不能按
      // UTF-8 解码后回写，否则内容会被破坏。
      const buffer = Buffer.from(await upstreamRes.arrayBuffer())
      const text = buffer.toString('utf8')
      if (playlistByUrl || playlistByType || playlistLooksLike(text)) {
        if (!playlistLooksLike(text)) {
          // 扩展名像清单但内容不是，原样返回
          res.writeHead(upstreamRes.status, {
            'Content-Type': contentType || 'application/octet-stream',
            ...corsHeaders()
          })
          res.end(buffer)
          return
        }
        const filtered = rewritePlaylist(text, upstream, (item) => toProxyUrl(item, referer))
        if (filtered.ads) {
          console.log(`[hls] 已过滤 ${filtered.ads} 段广告：${upstream}`)
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'X-Removed-Ads': String(filtered.ads),
          ...corsHeaders()
        })
        res.end(filtered.text)
        return
      }

      // 不是清单的小文件（密钥、短分片等）：原样返回字节
      res.writeHead(upstreamRes.status, {
        'Content-Type': contentType || 'application/octet-stream',
        ...corsHeaders()
      })
      res.end(buffer)
      return
    }

    const out: Record<string, string> = {
      'Content-Type': contentType || 'application/octet-stream',
      'Accept-Ranges': upstreamRes.headers.get('accept-ranges') ?? 'bytes',
      ...corsHeaders()
    }
    if (length) out['Content-Length'] = String(length)
    const contentRange = upstreamRes.headers.get('content-range')
    if (contentRange) out['Content-Range'] = contentRange
    res.writeHead(upstreamRes.status, out)

    if (!upstreamRes.body) {
      res.end()
      return
    }
    Readable.fromWeb(upstreamRes.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res)
  } catch (err) {
    fail(502, (err as Error).message || 'proxy failed')
  }
}

/** 起中转服务（只监听本机随机端口），返回端口 */
export function ensureHlsFilter(): Promise<number> {
  if (port) return Promise.resolve(port)
  if (starting) return starting
  starting = new Promise<number>((resolve, reject) => {
    server = createServer((req, res) => {
      void handle(req, res)
    })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      port = (server?.address() as AddressInfo).port
      resolve(port)
    })
  })
  return starting
}

/**
 * 把要播放的 m3u8 换成带广告过滤的中转地址。
 * 非 http(s)、本机地址（网盘中转本身）返回 null，调用方继续用原地址。
 */
export async function prepareHlsUrl(url: string, referer?: string): Promise<string | null> {
  const text = String(url ?? '').trim()
  if (!/^https?:\/\//i.test(text)) return null
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return null
  }
  if (isPrivateHost(parsed.hostname)) return null
  await ensureHlsFilter()
  return toProxyUrl(text, referer)
}
