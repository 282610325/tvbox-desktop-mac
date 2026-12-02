import { promises as fs } from 'node:fs'
import type {
  ConfigSource,
  HeaderRule,
  HtmlRules,
  LiveSource,
  ParseItem,
  ParsedConfig,
  Site,
  SiteType
} from '@shared/types'
import { fetchJson } from './http'
import { looksLikeCmsApi } from './cms'
import { isAdultSite } from './contentFilter'

/**
 * 配置解析层：同时吃 TVBox 兼容方言与本项目简洁方言。
 * 设计原则是「只做覆盖不做新增语义」——扩展字段对安卓 TVBox 无副作用。
 */

const STRING_TYPE_MAP: Record<string, SiteType> = {
  cms: 3,
  maccms: 3,
  apple: 3,
  apples: 3,
  '苹果cms': 3,
  api: 4,
  json: 4,
  html: 1,
  web: 1,
  rule: 1,
  rules: 1,
  page: 1,
  spider: 0,
  jar: 0,
  aggregate: 0,
  other: 2
}

/** 稳定短哈希，用于在没有 key 时生成站点标识 */
function shortHash(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

function normalizeApi(raw: string): string {
  const api = (raw ?? '').trim()
  if (!api) return ''
  if (/^https?:\/\//i.test(api)) return api
  if (/^(proxy|file|assets|clan|to)`?:\/\//i.test(api)) return api
  // 形如 cms1.example.com/api.php/provide/vod/ 的裸域名
  if (/^[\w.-]+\.[a-z]{2,}/i.test(api)) return `https://${api}`
  return api
}

function normalizeType(raw: unknown, api: string, rules?: HtmlRules): SiteType {
  const resolved = resolveType(raw, api, rules)
  // 标准 TVBox 配置用 type=1 表示 JSON 采集站（本项目内部这个值是「网页规则」）。
  // 没有手写规则、api 又明显是采集接口时，按 CMS 处理，避免整份公开配置导入后不可用。
  if (resolved === 1 && !rules && looksLikeCmsApi(api)) return 3
  return resolved
}

function resolveType(raw: unknown, api: string, rules?: HtmlRules): SiteType {
  if (typeof raw === 'number' && [0, 1, 2, 3, 4].includes(raw)) return raw as SiteType
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase()
    if (key) {
      const mapped = STRING_TYPE_MAP[key]
      if (mapped !== undefined) {
        // 'json' 映射到 4；如果 api 是标准采集接口，优先按 CMS 处理
        if (mapped === 4 && looksLikeCmsApi(api)) return 3
        return mapped
      }
      const asNum = Number(key)
      if (Number.isInteger(asNum) && asNum >= 0 && asNum <= 4) return asNum as SiteType
      // 配置里明确写了类型但我们不认识：如实标成「未知」，
      // 不要偷偷降级成 type=4（CMS 变体），否则 UI 会给出错误的可用性承诺。
      return 2
    }
  }
  // 完全没有类型信息时才按内容猜测
  if (rules && (rules.list || rules.search)) return 1
  if (/provide\/vod|api\.php|\/vod\//i.test(api)) return 3
  if (api) return 4
  return 2
}

function flag(raw: unknown, fallback = false): boolean {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw === 'boolean') return raw
  const n = Number(raw)
  if (!Number.isNaN(n)) return n !== 0
  const s = String(raw).toLowerCase()
  return s === 'true' || s === 'yes' || s === '1'
}

function normalizeRules(raw: unknown): HtmlRules | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = r[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return undefined
  }
  const rules: HtmlRules = {
    list: pick('list', 'vodList', 'listRule'),
    name: pick('name', 'vodName', 'title'),
    link: pick('link', 'vodLink', 'href'),
    pic: pick('pic', 'vodPic', 'image'),
    remarks: pick('remarks', 'vodRemarks', 'note'),
    search: pick('search', 'searchUrl'),
    detailName: pick('detailName'),
    detailContent: pick('detailContent', 'content'),
    playList: pick('playList', 'playFrom'),
    playItem: pick('playItem', 'playUrl')
  }
  const cleaned = Object.fromEntries(
    Object.entries(rules).filter(([, v]) => typeof v === 'string' && v)
  ) as HtmlRules
  return Object.keys(cleaned).length ? cleaned : undefined
}

export interface SiteNormalizeContext {
  sourceId: string
  sourceName: string
  defaults?: { timeout?: number; header?: Record<string, string> }
}

export function normalizeSite(input: unknown, ctx: SiteNormalizeContext): Site | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, any>
  const name = String(raw.name ?? raw.title ?? '').trim()
  const api = normalizeApi(String(raw.api ?? raw.url ?? raw.ext?.api ?? ''))
  if (!name && !api) return null

  const rules = normalizeRules(raw.rules ?? raw.ext?.rules)
  const type = normalizeType(raw.type, api, rules)
  const key = String(raw.key ?? raw.id ?? `csp_${shortHash(`${name}|${api}`)}`).trim()

  const site: Site = {
    key,
    name: name || key,
    type,
    api,
    ext: typeof raw.ext === 'string' ? raw.ext : raw.ext ? JSON.stringify(raw.ext) : undefined,
    jar: typeof raw.jar === 'string' ? raw.jar : undefined,
    searchable: flag(raw.searchable, true),
    quickSearch: flag(raw.quickSearch, flag(raw.searchable, true)),
    filterable: flag(raw.filterable, type === 3 || type === 4),
    playerType: Number(raw.playerType ?? 1) || 1,
    categories: Array.isArray(raw.categories) ? raw.categories.map(String) : undefined,
    style:
      raw.style && typeof raw.style === 'object'
        ? { type: raw.style.type, ratio: Number(raw.style.ratio) || undefined }
        : undefined,
    header: {
      ...(ctx.defaults?.header ?? {}),
      ...(raw.header && typeof raw.header === 'object' ? raw.header : {})
    },
    timeout: Number(raw.timeout) || ctx.defaults?.timeout,
    sourceId: ctx.sourceId,
    sourceName: ctx.sourceName,
    enabled: flag(raw.enabled, true),
    rules
  }
  if (!Object.keys(site.header ?? {}).length) delete site.header

  // 桌面端不支持的能力，显式标注原因，UI 上灰显而不是静默丢弃
  // 成人源优先判掉：名字或接口命中就直接禁用，不参与搜索、首页和测试
  if (isAdultSite(site)) {
    site.unsupported = '成人内容源，已自动禁用'
    site.searchable = false
    site.quickSearch = false
  } else if (
    !site.api ||
    /^csp_/i.test(site.api) ||
    /\.(js|py)(\?|$)/i.test(site.api) ||
    /drpy/i.test(site.api) ||
    /^(proxy|assets|file|clan|to):/i.test(site.api)
  ) {
    site.unsupported = '该站点依赖内置 Spider 或本地资源，桌面端无法直接请求'
    site.searchable = false
    site.quickSearch = false
  } else if (!/^https?:\/\//i.test(site.api)) {
    // 裸的类别名（如 py_cctv）或无法识别的协议，桌面端没有对应的运行时
    site.unsupported = '接口地址不是可请求的 http(s) 地址，桌面端无法使用'
    site.searchable = false
    site.quickSearch = false
  } else if (type === 0 && !looksLikeCmsApi(site.api)) {
    // 标准 TVBox 的 type=0 多数是 XML 采集接口；认不出采集特征的才当成需要 Spider
    site.unsupported = '需要配套 Spider（jar/dex），桌面端无法运行'
    site.searchable = false
    site.quickSearch = false
  } else if (type === 2) {
    site.unsupported = '未知站点类型，暂不支持'
    site.searchable = false
    site.quickSearch = false
  }
  return site
}

function normalizeParses(raw: unknown): ParseItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item): ParseItem | null => {
      if (!item || typeof item !== 'object') return null
      const p = item as Record<string, any>
      const url = String(p.url ?? '').trim()
      if (!url) return null
      return {
        name: String(p.name ?? '未命名解析'),
        type: Number(p.type ?? 1) || 1,
        url,
        ext: p.ext
      }
    })
    .filter((x): x is ParseItem => x !== null)
}

function normalizeLives(raw: unknown): LiveSource[] {
  if (!Array.isArray(raw)) return []
  const out: LiveSource[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({ name: '直播源', type: 0, url: item })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const l = item as Record<string, any>
    const url = String(l.url ?? '').trim()
    if (!url || /^(proxy|assets|clan|file|to):/i.test(url)) continue
    out.push({
      name: String(l.name ?? '直播源'),
      type: l.type ?? 0,
      url,
      epg: l.epg ? String(l.epg) : undefined
    })
  }
  return out
}

function normalizeHeaderRules(raw: unknown): HeaderRule[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item): HeaderRule | null => {
      if (!item || typeof item !== 'object') return null
      const h = item as Record<string, any>
      if (!h.host || !h.header) return null
      return { host: String(h.host), header: h.header as Record<string, string> }
    })
    .filter((x): x is HeaderRule => x !== null)
}

/** 把任意一份配置 JSON 归一化成内部结构 */
export function parseConfig(rawInput: unknown, ctx: SiteNormalizeContext): ParsedConfig {
  const raw = (rawInput ?? {}) as Record<string, any>
  const ext = (raw.tvboxDesktop ?? {}) as Record<string, any>
  const settings = (raw.settings ?? {}) as Record<string, any>

  const defaults = {
    timeout: Number(ext.timeout ?? settings.timeout ?? ctx.defaults?.timeout) || undefined,
    header: {
      ...(ctx.defaults?.header ?? {}),
      ...(raw.header && typeof raw.header === 'object' ? raw.header : {})
    }
  }

  const sitesRaw = Array.isArray(raw.sites) ? raw.sites : []
  const seen = new Set<string>()
  const sites: Site[] = []
  for (const item of sitesRaw) {
    const site = normalizeSite(item, { ...ctx, defaults })
    if (!site) continue
    if (seen.has(site.key)) continue
    seen.add(site.key)
    sites.push(site)
  }

  return {
    name: String(raw.name ?? ext.name ?? ctx.sourceName ?? '未命名配置'),
    notice: raw.notice ? String(raw.notice) : undefined,
    sites,
    parses: normalizeParses(raw.parses),
    lives: normalizeLives(raw.lives),
    flags: Array.isArray(raw.flags) ? raw.flags.map(String) : [],
    headers: normalizeHeaderRules(raw.headers ?? settings.headers),
    theme: (raw.theme ?? ext.theme) as ParsedConfig['theme'],
    externalPlayer: (raw.externalPlayer ?? ext.externalPlayer) as ParsedConfig['externalPlayer'],
    home: (raw.home ?? ext.home) as ParsedConfig['home'],
    raw: rawInput
  }
}

/** 拉取（或读取本地）一份配置源，返回归一化结果 */
export async function loadConfigSource(
  source: Pick<ConfigSource, 'id' | 'name' | 'url' | 'kind'>,
  timeout = 20
): Promise<ParsedConfig> {
  let json: unknown
  if (source.kind === 'file') {
    const text = await fs.readFile(source.url, 'utf-8')
    json = JSON.parse(text.replace(/^\uFEFF/, ''))
  } else {
    json = await fetchJson(source.url, { timeout })
  }
  if (json && typeof json === 'object' && Array.isArray((json as Record<string, unknown>).storeHouse)) {
    return loadMultiRepo(json as Record<string, unknown>, source, timeout)
  }
  return parseConfig(json, { sourceId: source.id, sourceName: source.name, defaults: { timeout } })
}

/* ---------- 多仓配置（storeHouse） ---------- */

interface StoreRepo {
  name: string
  url: string
}

/** 有限并发地跑一段异步任务，多仓几十个地址时不至于一次性全打出去 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const idx = cursor++
      if (idx >= items.length) return
      out[idx] = await fn(items[idx])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/**
 * 多仓配置：顶层是 `storeHouse: [{ sourceName, sourceUrl }]`，每个地址是
 * 一份独立的普通配置。这里把它们逐个拉下来合并成一份，站点、直播、解析都并在一起，
 * 这样后续的解析 / 搜索逻辑完全不用改。
 *
 * 拉不动的仓库直接跳过（公开仓库失效很常见），notice 里给出成功数量。
 * 以 .m3u / .txt 结尾的条目本身就是直播清单，直接作为直播源收进来。
 * 嵌套的多仓不再继续展开，避免循环。
 */
async function loadMultiRepo(
  raw: Record<string, unknown>,
  source: Pick<ConfigSource, 'id' | 'name'>,
  timeout: number
): Promise<ParsedConfig> {
  const entries = Array.isArray(raw.storeHouse) ? (raw.storeHouse as unknown[]) : []
  const repos: StoreRepo[] = []
  const seen = new Set<string>()
  for (const item of entries) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const url = String(row.sourceUrl ?? '').trim()
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    repos.push({ name: String(row.sourceName ?? '').trim() || url, url })
  }

  const perTimeout = Math.max(6, Math.min(timeout, 10))
  const results = await mapLimit(repos, 6, async (repo) => {
    // 直播清单不需要请求，直接交给 normalizeLives
    if (/\.(m3u8?|txt)(\?|$)/i.test(repo.url)) {
      return { repo, raw: { lives: [{ name: repo.name, type: 0, url: repo.url }] } }
    }
    try {
      const json = await fetchJson<Record<string, unknown>>(repo.url, { timeout: perTimeout })
      if (!json || typeof json !== 'object' || Array.isArray(json)) return null
      // 嵌套多仓不展开
      if (Array.isArray(json.storeHouse)) return null
      return { repo, raw: json }
    } catch {
      return null
    }
  })

  const sites: unknown[] = []
  const lives: unknown[] = []
  const parses: unknown[] = []
  const headers: unknown[] = []
  const liveSeen = new Set<string>()
  const parseSeen = new Set<string>()
  let ok = 0

  for (const item of results) {
    if (!item) continue
    const cfg = item.raw as Record<string, unknown>
    const hasContent =
      Array.isArray(cfg.sites) || Array.isArray(cfg.lives) || Array.isArray(cfg.parses)
    if (!hasContent) continue
    ok++
    if (Array.isArray(cfg.sites)) sites.push(...cfg.sites)
    if (Array.isArray(cfg.lives)) {
      for (const live of cfg.lives) {
        const url = typeof live === 'string' ? live : String((live as any)?.url ?? '')
        if (!url || liveSeen.has(url)) continue
        liveSeen.add(url)
        lives.push(live)
      }
    }
    if (Array.isArray(cfg.parses)) {
      for (const parse of cfg.parses) {
        const url = String((parse as any)?.url ?? '')
        if (!url || parseSeen.has(url)) continue
        parseSeen.add(url)
        parses.push(parse)
      }
    }
    if (Array.isArray(cfg.headers)) headers.push(...cfg.headers)
  }

  const merged: Record<string, unknown> = {
    name: source.name,
    notice: `多仓配置：共 ${repos.length} 个仓库，成功加载 ${ok} 个`,
    sites,
    lives,
    parses,
    headers
  }
  return parseConfig(merged, {
    sourceId: source.id,
    sourceName: source.name,
    defaults: { timeout }
  })
}
