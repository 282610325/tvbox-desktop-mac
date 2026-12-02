import * as cheerio from 'cheerio'
import type { Site, TestResult } from '@shared/types'
import { buildCmsUrl, isCmsOk, isXmlApi, parseCmsXml } from './cms'
import { fetchText, matchHeaderRules, parseLooseJson } from './http'
import { getSettings } from './settings'
import { blockedHosts, blockIfDeadly, hostOf, unblockHost } from './siteBlacklist'
import { getParsed, listSources } from './sources'
import { readStore, writeStore } from './store'

const NAME = 'sites'

/** 黑名单标记写进 unsupported，界面上和 Spider 站一起归到「不可用」，不参与搜索 */
const BLACKLIST_NOTE = '已加入失效源黑名单（测试未通过），可在「影视源」页清空'

export interface SiteOverride {
  enabled?: boolean
  order?: number
  health?: number
  header?: Record<string, string>
  timeout?: number
  name?: string
}

type OverrideMap = Record<string, SiteOverride>

async function readOverrides(): Promise<OverrideMap> {
  const data = await readStore<OverrideMap>(NAME, {})
  return data && typeof data === 'object' ? data : {}
}

async function writeOverrides(map: OverrideMap): Promise<void> {
  writeStore(NAME, map)
}

/**
 * 汇总所有启用配置源的站点。
 * 去重规则：同名 key 以「配置源列表顺序在前」的为准（后面的源不覆盖前面的）。
 */
export async function getSites(): Promise<Site[]> {
  const sources = await listSources()
  const overrides = await readOverrides()
  const blocked = await blockedHosts()
  const seen = new Set<string>()
  const out: Site[] = []

  for (const source of sources) {
    if (!source.enabled) continue
    const parsed = getParsed(source.id)
    if (!parsed) continue
    for (const site of parsed.sites) {
      if (seen.has(site.key)) continue
      seen.add(site.key)
      const ov = overrides[site.key]
      const merged: Site = { ...site }
      if (ov) {
        if (ov.enabled !== undefined) merged.enabled = ov.enabled
        if (ov.name) merged.name = ov.name
        if (ov.timeout) merged.timeout = ov.timeout
        if (ov.header) merged.header = { ...merged.header, ...ov.header }
        if (ov.health !== undefined) merged.health = ov.health
      }
      // 测试失败过的 host 直接标成不可用：搜索、首页都不再请求它
      if (blocked.size && merged.api && !merged.unsupported) {
        const host = hostOf(merged.api)
        if (host && blocked.has(host)) merged.unsupported = BLACKLIST_NOTE
      }
      out.push(merged)
    }
  }

  out.sort((a, b) => {
    const oa = overrides[a.key]?.order ?? Number.MAX_SAFE_INTEGER
    const ob = overrides[b.key]?.order ?? Number.MAX_SAFE_INTEGER
    if (oa !== ob) return oa - ob
    return a.name.localeCompare(b.name, 'zh-Hans-CN')
  })
  return out
}

export async function getSite(key: string): Promise<Site | undefined> {
  return (await getSites()).find((s) => s.key === key)
}

export async function setSiteEnabled(key: string, enabled: boolean): Promise<void> {
  const map = await readOverrides()
  map[key] = { ...(map[key] ?? {}), enabled }
  await writeOverrides(map)
}

export async function setSitesEnabled(keys: string[], enabled: boolean): Promise<void> {
  const map = await readOverrides()
  for (const key of keys) map[key] = { ...(map[key] ?? {}), enabled }
  await writeOverrides(map)
}

export async function setSiteOrder(key: string, order: number): Promise<void> {
  const map = await readOverrides()
  map[key] = { ...(map[key] ?? {}), order }
  await writeOverrides(map)
}

/** 合并全局 headers 规则与站点自身请求头 */
export async function resolveHeader(site: Site, url: string): Promise<Record<string, string>> {
  const sources = await listSources()
  const rules = sources
    .filter((s) => s.enabled)
    .flatMap((s) => getParsed(s.id)?.headers ?? [])
  const settings = await getSettings()
  return {
    'User-Agent': settings.userAgent,
    ...matchHeaderRules(url, rules),
    ...(site.header ?? {})
  }
}

/** 测试失败的处理：网络类失败顺手记进黑名单，下次加载直接跳过 */
async function failTest(site: Site, message: string, ms = 0): Promise<TestResult> {
  if (site.api) await blockIfDeadly(site.api, site.name, message)
  return { ok: false, ms, message }
}

/**
 * 测试请求重试一次。
 *
 * 公开采集站经常有偶发的连接重置 / DNS 抖动，一次失败就判死刑会让用户
 * 看到「测试不通过」但搜索又能用。多试一次能过滤掉大部分瞬时失败。
 */
async function fetchTextRetry(
  url: string,
  options: { header?: Record<string, string>; timeout: number },
  tries = 2
): Promise<string> {
  let last: unknown
  for (let i = 0; i < tries; i++) {
    try {
      return await fetchText(url, options)
    } catch (err) {
      last = err
      if (i < tries - 1) await new Promise((r) => setTimeout(r, 700))
    }
  }
  throw last
}

/** 连通性测试：发一次最小请求，能解析出结果就算通 */
export async function testSite(key: string): Promise<TestResult> {
  const site = await getSite(key)
  if (!site) return { ok: false, ms: 0, message: '站点不存在' }
  // 黑名单里的站点允许重测，测通会自动解封；别的 unsupported（Spider 等）没有重试意义
  if (site.unsupported && site.unsupported !== BLACKLIST_NOTE) {
    return { ok: false, ms: 0, message: site.unsupported }
  }
  if (!site.api) return { ok: false, ms: 0, message: '站点未配置接口地址' }

  const settings = await getSettings()
  const timeout = site.timeout ?? settings.timeout
  const start = Date.now()

  try {
    if (site.type === 0 || site.type === 3 || site.type === 4) {
      const xml = isXmlApi(site.api)
      const ac = !xml && /\{ac\}/i.test(site.api) ? 'videolist' : 'detail'
      // 测试要和真实使用一致：先用关键词搜一次，再用最新列表兜底。
      // 有的站只支持其中一种请求姿势，只测一种会把能用的源误判成失效。
      const probes: Array<{ ac: 'detail' | 'videolist'; wd?: string; pg: number }> = [
        { ac, wd: '电影', pg: 1 },
        { ac: 'detail', pg: 1 }
      ]
      let lastError = ''

      for (const query of probes) {
        const url = buildCmsUrl(site, query)
        const header = await resolveHeader(site, url)
        // 网络失败在 fetchTextRetry 里已经重试过，换参数也不会变好，直接抛出交给外层捕获
        const text = await fetchTextRetry(url, { header, timeout })

        if (xml) {
          const items = parseCmsXml(text)
          if (!items.length && !/<rss/i.test(text)) {
            lastError = '接口返回的不是有效 XML'
            continue
          }
          await saveHealth(key, Date.now() - start)
          await unblockHost(site.api)
          return {
            ok: true,
            ms: Date.now() - start,
            message: items.length
              ? `正常，返回 ${items.length} 条`
              : '接口连通（列表为空，仍可用关键词搜索）',
            sample: String(items[0]?.vod_name ?? '')
          }
        }

        let payload: Record<string, unknown>
        try {
          payload = parseLooseJson<Record<string, unknown>>(text)
        } catch (err) {
          lastError = (err as Error).message
          continue
        }
        if (!isCmsOk(payload)) {
          lastError = `接口返回异常：${String((payload as any).msg ?? 'code 非成功')}`
          continue
        }
        const list = (payload as any).list
        const count = Array.isArray(list) ? list.length : 0
        await saveHealth(key, Date.now() - start)
        await unblockHost(site.api)
        return {
          ok: true,
          ms: Date.now() - start,
          message: count ? `正常，返回 ${count} 条` : '接口连通（列表为空，仍可用关键词搜索）',
          sample: String((list?.[0] as any)?.vod_name ?? '')
        }
      }

      return failTest(site, lastError || '接口没有返回可解析的数据', Date.now() - start)
    }

    if (site.type === 1) {
      // 网页规则站：请求搜索地址，再用 rules.list 选择器验证页面结构是否还认得出来。
      // 注意 rules.list 是 CSS 选择器而不是 URL，不能拿它去发请求。
      const selector = site.rules?.list?.trim()
      const template = (site.rules?.search || site.api).trim()
      const target = template.replace(/\{(wd|kw|key|keyword)\}/gi, encodeURIComponent('测试'))
      if (!/^https?:\/\//i.test(target)) {
        return { ok: false, ms: 0, message: '网页规则站需要一个 http(s) 地址，当前地址不可请求' }
      }
      const header = await resolveHeader(site, target)
      const text = await fetchTextRetry(target, { header, timeout })
      const len = text.length
      if (len < 50) return failTest(site, '页面内容过短，可能被拦截', Date.now() - start)
      if (selector) {
        const count = cheerio.load(text)(selector).length
        if (!count) {
          return failTest(
            site,
            `页面可访问，但列表选择器「${selector}」没有匹配到节点，规则可能已失效`,
            Date.now() - start
          )
        }
        await saveHealth(key, Date.now() - start)
        await unblockHost(site.api)
        return { ok: true, ms: Date.now() - start, message: `正常，匹配到 ${count} 个列表节点` }
      }
      await saveHealth(key, Date.now() - start)
      await unblockHost(site.api)
      return { ok: true, ms: Date.now() - start, message: `正常，页面 ${len} 字节` }
    }

    return { ok: false, ms: 0, message: site.unsupported ?? '该类型暂不支持测试' }
  } catch (err) {
    await saveHealth(key, -1)
    return failTest(site, (err as Error).message, Date.now() - start)
  }
}

async function saveHealth(key: string, ms: number): Promise<void> {
  const map = await readOverrides()
  map[key] = { ...(map[key] ?? {}), health: ms }
  await writeOverrides(map)
}
