import * as cheerio from 'cheerio'
import type { Site } from '@shared/types'

/**
 * 苹果CMS(MacCMS V10) 接口地址构造。
 * 同时支持「基地址 + 参数」和「模板地址（含 {ac} {wd} {pg} {t} {ids} 占位符）」两种写法。
 */

/**
 * 标准 TVBox 配置里 type=1 常用来表示 JSON 采集站（api 一般带 provide/vod 或 api.php），
 * 而本项目内部把 type=1 当网页规则站。导入时用这个判断做一次兼容映射。
 */
export function looksLikeCmsApi(api: string): boolean {
  return /provide\/vod|api\.php|xml\.php|at\/xml/i.test(api ?? '')
}

/** XML 版采集接口：路径里带 /at/xml、xml.php 或直接以 .xml 结尾 */
export function isXmlApi(api: string): boolean {
  return /at\/xml|xml\.php|\.xml(\?|$)/i.test(api ?? '')
}

/**
 * 解析 MacCMS 的 XML 返回（标准 TVBox type=0 采集站）。
 *
 * 结构是 `<rss><list><video>…</video></list></rss>`，剧集在
 * `<dl><dd flag="线路名"><![CDATA[名称$地址#名称$地址]]></dd></dl>` 里。
 * 这里转成和 JSON 接口一致的扁平字段，后面的 Vod / 线路解析可以直接复用。
 */
export function parseCmsXml(text: string): Array<Record<string, unknown>> {
  const $ = cheerio.load(text, { xmlMode: true })
  const out: Array<Record<string, unknown>> = []
  $('video').each((_i, el) => {
    const node = $(el)
    const pick = (tag: string): string => node.children(tag).first().text().trim()
    const froms: string[] = []
    const urls: string[] = []
    node.find('dd').each((j, dd) => {
      const item = $(dd)
      const content = item.text().trim()
      if (!content) return
      froms.push((item.attr('flag') ?? '').trim() || `线路${j + 1}`)
      urls.push(content)
    })
    out.push({
      vod_id: pick('id'),
      vod_name: pick('name'),
      vod_pic: pick('pic'),
      vod_remarks: pick('note'),
      vod_year: pick('year'),
      vod_area: pick('area'),
      vod_actor: pick('actor'),
      vod_director: pick('director'),
      type_name: pick('type'),
      vod_score: pick('score'),
      vod_content: pick('des'),
      vod_play_from: froms.join('$$$'),
      vod_play_url: urls.join('$$$')
    })
  })
  return out
}

export interface CmsQuery {
  ac?: 'list' | 'detail' | 'videolist'
  wd?: string
  pg?: number | string
  t?: number | string
  ids?: number | string
  h?: string
  /** 年份筛选，如 2024；空串表示全部 */
  year?: string
  /** 地区筛选，如 大陆 / 美国；空串表示全部 */
  area?: string
}

const PLACEHOLDERS: Array<[keyof CmsQuery, RegExp]> = [
  ['ac', /\{ac\}/g],
  ['wd', /\{(wd|kw|key|keyword)\}/g],
  ['pg', /\{(pg|page)\}/g],
  ['t', /\{(t|type|typeid|class)\}/g],
  ['ids', /\{(ids|id)\}/g],
  ['year', /\{year\}/g],
  ['area', /\{area\}/g]
]

export function buildCmsUrl(site: Site, query: CmsQuery): string {
  const api = site.api ?? ''
  let templated = false
  let url = api

  for (const [key, re] of PLACEHOLDERS) {
    if (re.test(url)) {
      templated = true
      const value = query[key]
      url = url.replace(re, value === undefined ? '' : encodeURIComponent(String(value)))
    }
  }

  if (templated) {
    let out = url.replace(/\{h\}/g, String(query.h ?? ''))
    // 模板里没有 {ids} 槽位时，详情请求还是要能带上 ids：
    // 只替换不追加的话，`?ac={ac}&t={t}&pg={pg}&wd={wd}` 这种模板
    // 永远取不到详情页（实测桩上就是这个现象——点进去一直解析不出剧集）。
    if (query.ids !== undefined && !/[?&]ids=/.test(out)) {
      const sep = out.includes('?') ? (out.endsWith('?') || out.endsWith('&') ? '' : '&') : '?'
      out = `${out}${sep}ids=${encodeURIComponent(String(query.ids))}`
    }
    // 年份 / 地区同样：模板里没有槽位时补在末尾，站点认不认由它自己决定
    for (const key of ['year', 'area'] as const) {
      const value = query[key]
      if (!value || value === '更早') continue
      if (new RegExp(`[?&]${key}=`).test(out)) continue
      const sep = out.includes('?') ? (out.endsWith('?') || out.endsWith('&') ? '' : '&') : '?'
      out = `${out}${sep}${key}=${encodeURIComponent(value)}`
    }
    return out
  }

  // 基地址模式：安全拼接查询串
  const params = new URLSearchParams()
  if (query.ac) params.set('ac', query.ac)
  if (query.wd !== undefined) params.set('wd', query.wd)
  if (query.pg !== undefined) params.set('pg', String(query.pg))
  if (query.t !== undefined && query.t !== '') params.set('t', String(query.t))
  if (query.ids !== undefined) params.set('ids', String(query.ids))
  // 「更早」是本地聚合条件（2014 及以前），不能当成具体年份发给接口
  if (query.year && query.year !== '更早') params.set('year', query.year)
  if (query.area) params.set('area', query.area)

  const qs = params.toString()
  if (!qs) return url
  const sep = url.includes('?') ? (url.endsWith('?') || url.endsWith('&') ? '' : '&') : '?'
  return `${url}${sep}${qs}`
}

/**
 * 分类浏览用的地址，和 buildCmsUrl 的区别是 t 可以传多个。
 *
 * 苹果CMS 把同一个大类拆成一堆叶子分类（电影 → 动作片/喜剧片/爱情片…），
 * 而**父分类 id 查不出任何东西**（实测 t=1 返回 0 条），只能落到叶子上。
 *
 * 注意：**不要指望把多个叶子 id 并列进同一次请求**。实测重复的 t 参数是
 * 「最后一个生效」而不是 OR——`t=6&t=7` 的 total 等于 t=7 的 total、返回的也全是
 * 喜剧片，`t=6,7` 则只认第一个。所以调用方（category.ts）对每个子分类单独发一次请求，
 * 拿回来自己合并；这里传多个 id 只是给模板式站点留个兜底。
 * 模板式站点只有一个 {t} 槽位，塞不下多个值，只取第一个叶子。
 */
export function buildCmsBrowseUrl(
  site: Site,
  ac: string,
  types: string[],
  pg: number,
  filters: { year?: string; area?: string } = {}
): string {
  const api = site.api ?? ''
  // 只要地址里有任何占位符就算模板式。不能只认 {t}：像
  // `...?ac={ac}&pg={pg}&wd={wd}` 这种没有 {t} 的模板，如果走下面的「追加参数」
  // 分支，模板里的字面量 {ac}/{pg}/{wd} 会和新参数同时留在 URL 上，
  // 服务端读到哪一个完全看它先取哪个，等于随机。
  const templated = /\{(ac|wd|kw|key|keyword|pg|page|t|type|typeid|class|ids|id|h|year|area)\}/.test(api)
  if (templated) {
    return buildCmsUrl(site, {
      ac: ac as CmsQuery['ac'],
      t: types[0] ?? '',
      pg,
      year: filters.year && filters.year !== '更早' ? filters.year : undefined,
      area: filters.area
    })
  }
  const params = new URLSearchParams()
  params.set('ac', ac)
  for (const t of types) if (t) params.append('t', t)
  params.set('pg', String(pg))
  if (filters.year && filters.year !== '更早') params.set('year', filters.year)
  if (filters.area) params.set('area', filters.area)
  const sep = api.includes('?') ? (api.endsWith('?') || api.endsWith('&') ? '' : '&') : '?'
  return `${api}${sep}${params.toString()}`
}

/** 归一化苹果CMS 返回，容忍 code 为 1 / "1" / "ok" 等写法 */
export function isCmsOk(payload: unknown): boolean {  if (!payload || typeof payload !== 'object') return false
  const code = (payload as Record<string, unknown>).code
  if (code === undefined || code === null || code === '') return true
  const s = String(code).toLowerCase()
  return s === '1' || s === 'true' || s === 'ok' || s === 'success' || s === '200'
}

export function asArray<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[]
  if (value && typeof value === 'object') return [value as T]
  return []
}
