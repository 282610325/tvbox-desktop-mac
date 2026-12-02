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

/**
 * 这些失败说明「连不上」，才值得拉黑。
 *
 * 只认连接层面的错误：HTTP 4xx/5xx、接口返回空列表、返回 HTML 等都可能是
 * 临时风控或测试请求姿势不对 —— 用户实测这类站点搜索还能正常用，直接拉黑
 * 会把可用源藏起来，所以这些情况只在界面上显示失败原因，不进黑名单。
 */
const BLOCKING_FAILURES =
  /超时|timeout|ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONNABORTED|UND_ERR|fetch failed|网络请求失败|SSL|证书/i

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

/**
 * 真正参与「加载时跳过」的 host。
 *
 * 历史版本把「接口连通但没返回数据」「HTTP 403」这类失败也拉黑了，
 * 但很多站只是测试姿势不对或临时风控，搜索其实还能用。这里按当前规则
 * 重新过滤一遍，旧记录里不属于连接失败的自动恢复显示（记录本身留着，
 * 用户可以在界面上手动清掉）。
 */
export async function blockedHosts(): Promise<Set<string>> {
  const map = await readMap()
  return new Set(
    Object.values(map)
      .filter((item) => BLOCKING_FAILURES.test(item.reason ?? ''))
      .map((item) => item.host)
  )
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
