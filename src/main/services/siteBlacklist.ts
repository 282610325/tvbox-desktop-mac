import type { BlockedHost } from '@shared/types'
import { readStore, writeStore } from './store'

/**
 * 失效站点黑名单。
 *
 * 影视源大多是公开采集站，失效很快。用户在「影视源」页点「测试」时，
 * 连不上的站点会被记进来；之后加载站点列表时直接标成不支持，搜索、首页
 * 都不会再去请求它，省得每次搜索都白等一轮超时。
 *
 * 按 host 记录而不是按 key：同一个采集站会以不同 key、不同订阅地址反复出现，
 * GitHub 上换个仓库又会被集成进来，只有域名是稳定的身份。
 *
 * 集成新源时先看这份名单：运行时数据在
 * `~/Library/Application Support/TVBox Desktop/site-blacklist.json`，
 * 命中同一 host 的接口直接跳过，不必再放进来让用户重测一遍。
 */

const NAME = 'site-blacklist'

type BlockedMap = Record<string, BlockedHost>

/** 这些失败说明源本身有问题，值得拉黑 */
const BLOCKING_FAILURES =
  /超时|timeout|HTTP [45]\d\d|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|fetch failed|network|返回异常|未返回数据|内容过短|没有匹配到节点|无法请求/i

async function readMap(): Promise<BlockedMap> {
  const data = await readStore<BlockedMap>(NAME, {})
  return data && typeof data === 'object' ? data : {}
}

/** 从站点接口地址里取 host；不是 http(s) 时返回空串（Spider 之类不该进黑名单） */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.host.toLowerCase()
  } catch {
    return ''
  }
}

export async function listBlocked(): Promise<BlockedHost[]> {
  const map = await readMap()
  return Object.values(map).sort((a, b) => b.at - a.at)
}

export async function blockedHosts(): Promise<Set<string>> {
  return new Set(Object.keys(await readMap()))
}

/** 测试失败时调用。只处理网络/接口层面的失败，前置校验（Spider、未配置）不记 */
export async function blockIfDeadly(
  api: string,
  name: string,
  reason: string
): Promise<boolean> {
  if (!BLOCKING_FAILURES.test(reason)) return false
  const host = hostOf(api)
  if (!host) return false
  const map = await readMap()
  map[host] = { host, name, reason, at: Date.now() }
  writeStore(NAME, map)
  return true
}

/** 测试通过时把 host 从黑名单里放出来（源可能只是临时挂了） */
export async function unblockHost(api: string): Promise<void> {
  const host = hostOf(api)
  if (host) await unblockByHost(host)
}

/** 手动移出黑名单：用户在界面上看到某条记录，点一下恢复 */
export async function unblockByHost(host: string): Promise<void> {
  const key = (host ?? '').trim().toLowerCase()
  if (!key) return
  const map = await readMap()
  if (!map[key]) return
  delete map[key]
  writeStore(NAME, map)
}

export async function clearBlocked(): Promise<void> {
  writeStore(NAME, {})
}
