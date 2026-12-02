import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { ConfigSource, SourcePresetInfo } from '@shared/types'
import { addSource, listSources, syncSource } from './sources'
import { readStore, writeStore } from './store'

/** 记住「内置订阅已经送过了」，避免用户删光后重启又冒出来 */
const BUNDLED_FLAG = 'bundled-sources'
/** 记录内置订阅快照的内容指纹，预设内容更新时用它判断要不要重写 */
const CONTENT_FLAG = (id: string): string => `preset-content:${id}`

/**
 * 内置推荐订阅。
 *
 * 打包版走 `ensureBundledSources()`：装完直接就是「带源」状态，打开就能搜。
 * 设置页里仍然把它列出来，用户可以随时删掉，删干净了也不会自己长回来。
 *
 * 点「添加」时会把配置内容落到 <数据目录>/presets/<id>.json，
 * 而不是引用仓库里的 samples/，这样仓库删了、应用换台机器也能继续用。
 */
export interface SourcePreset {
  id: string
  name: string
  desc: string
  /** 给界面显示用：这个订阅里有几个站点 */
  siteCount: number
  /** 给界面显示用：这个订阅里有几个直播源 */
  liveCount: number
  /** 远程订阅：添加时直接登记这个地址，内容随站点更新 */
  url?: string
  /** 本地快照：添加时把内容写到数据目录，不依赖原站点 */
  config?: {
    format: string
    name: string
    note: string
    sites: Record<string, unknown>[]
    lives: Record<string, unknown>[]
    tvboxDesktop?: Record<string, unknown>
  }
}

const PUBLIC_CMS: SourcePreset = {
  id: 'public-cms',
  name: '公开可用源（苹果CMS 采集站）',
  desc: '40 个公开采集接口（2026-12-01 从 GitHub 上近期仍在更新的 TVBox 配置仓库汇总去重后集成），全部是标准苹果CMS v10 的 /api.php/provide/vod。这类源随时可能失效，失效后在「影视源」页点「测试」即可看出来。',
  siteCount: 40,
  liveCount: 1,
  config: {
    format: 'tvbox-desktop/1',
    name: '公开可用源（苹果CMS 采集站）',
    note: '前 10 个是 2026-11-23 实测存活的接口（含 LibreTV 讨论区里的金鹰 / 百度 / 最大资源）。2026-12-01 又从 GitHub 上近期仍在更新的几个 TVBox 配置仓库（cluntop/tvbox、lsx9988/my-tvbox-cfg、xiongjian83/TvBox、fangkuia/XPTV、franksun1211/TVBOX、fenghao0/tvbox-jk）汇总去重，补了 30 个正规影视采集站；成人向站点已按名称剔除。这批新增的没有逐个实测，接口随时可能失效，在「影视源」页点「测试」即可筛掉。2026-12-03 补入「牛牛资源」：它的「4K电影」分类实测有 3840x2074 的《攻壳机动队4K》和 3840x1640 的《泰坦尼克号4K》，是继最大资源之后第二个能直连拉到真 2160p 的接口。',
    sites: [
      {
        key: 'ffzy',
        name: '非凡资源',
        type: 'cms',
        api: 'https://api.ffzyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'hongniu',
        name: '红牛资源',
        type: 'cms',
        api: 'https://www.hongniuzy2.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'hhzy',
        name: '豪华资源',
        type: 'cms',
        api: 'https://hhzyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'wujin',
        name: '无尽资源',
        type: 'cms',
        api: 'https://api.wujinapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'modu',
        name: '魔都资源',
        type: 'cms',
        api: 'https://www.mdzyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'zy360',
        name: '360资源',
        type: 'cms',
        api: 'https://360zy.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'dyttzyw',
        name: '电影天堂（新）',
        type: 'cms',
        api: 'http://dyttzyw.com/api.php/provide/vod',
        searchable: 1
      },
      // 下面 3 个来自 LibreTV discussions/652，2026-11-23 实测：
      // 搜索「庆余年」有结果、详情有剧集、剧集 m3u8 能直接 200 拉取。
      {
        key: 'jyzy',
        name: '金鹰资源',
        type: 'cms',
        api: 'http://jyzyapi.com/provide/vod/from/jinyingm3u8',
        searchable: 1
      },
      {
        key: 'apibd',
        name: '百度资源',
        type: 'cms',
        api: 'http://api.apibdzy.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'zuidazy',
        name: '最大资源',
        type: 'cms',
        api: 'http://zuidazy.me/api.php/provide/vod',
        searchable: 1
      },
      // 与最大资源同一上游的第二个 4K 供给：4K 分类里有《泰坦尼克号4K》3840x1640、
      // 《攻壳机动队4K》3840x2074 这类真 2160p 片源，作为兜底域名一起内置
      {
        key: 'niuniu',
        name: '牛牛资源',
        type: 'cms',
        api: 'https://api.niuniuzy.me/api.php/provide/vod',
        searchable: 1
      },
      // 以下 30 个是 2026-12-01 从 GitHub 近期更新的配置仓库汇总所得，未逐个实测
      {
        key: 'lziapi',
        name: '量子资源',
        type: 'cms',
        api: 'https://cj.lziapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'sonyapi',
        name: '索尼资源',
        type: 'cms',
        api: 'https://suoniapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'guangsu',
        name: '光速资源',
        type: 'cms',
        api: 'https://api.guangsuapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'bfzy',
        name: '暴风资源',
        type: 'cms',
        api: 'https://bfzyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'tiankong',
        name: '天空资源',
        type: 'cms',
        api: 'https://api.tiankongapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'wolong',
        name: '卧龙资源',
        type: 'cms',
        api: 'https://collect.wolongzyw.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'sdzy',
        name: '闪电资源',
        type: 'cms',
        api: 'http://sdzyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'xinlang',
        name: '新浪资源',
        type: 'cms',
        api: 'http://api.xinlangapi.com/xinlangapi.php/provide/vod',
        searchable: 1
      },
      {
        key: 'jszy',
        name: '极速资源',
        type: 'cms',
        api: 'https://jszyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'yhzy',
        name: '樱花资源',
        type: 'cms',
        api: 'https://m3u8.apiyhzy.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'keke',
        name: '可可资源',
        type: 'cms',
        api: 'https://caiji.kekezyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'qhzy',
        name: '奇虎资源',
        type: 'cms',
        api: 'https://caiji.qhzyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'damo',
        name: '大漠资源',
        type: 'cms',
        api: 'https://damozy.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'kuaikan',
        name: '快看资源',
        type: 'cms',
        api: 'https://kuaikan-api.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'kuaiyun',
        name: '快云资源',
        type: 'cms',
        api: 'https://www.kuaiyunzy.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'skm3u8',
        name: '速看资源',
        type: 'cms',
        api: 'https://ziyuan.skm3u8.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'tomcaiji',
        name: 'TOM 资源',
        type: 'cms',
        api: 'https://api.tomcaiji.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'kczy',
        name: '快车资源',
        type: 'cms',
        api: 'https://caiji.kczyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'yikan',
        name: '易看资源',
        type: 'cms',
        api: 'https://api.yikanapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'feisu',
        name: '飞速资源',
        type: 'cms',
        api: 'https://www.feisuzy.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'leshi',
        name: '乐视资源',
        type: 'cms',
        api: 'https://leshizyapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'huyaapi',
        name: '虎牙资源',
        type: 'cms',
        api: 'https://www.huyaapi.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'kuake',
        name: '夸克资源',
        type: 'cms',
        api: 'http://kuakezy1.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'xkan',
        name: '享看资源',
        type: 'cms',
        api: 'https://xkanzy10.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'mkzy',
        name: '秒看资源',
        type: 'cms',
        api: 'https://mkzy.vip/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'leida',
        name: '电影雷达',
        type: 'cms',
        api: 'https://www.dianyingleida.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'rrvip',
        name: '人人影视',
        type: 'cms',
        api: 'https://www.rrvipw.com/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'jiguang',
        name: '极光资源',
        type: 'cms',
        api: 'https://jiguang.la/api.php/provide/vod',
        searchable: 1
      },
      {
        key: 'zy042',
        name: '42 资源',
        type: 'cms',
        api: 'https://www.42.la/api.php/provide/vod',
        searchable: 1
      }
    ],
    // 只留 IPv4 那一条。实测 Gather.m3u 的 123 条线路里 108 条（88%）拉不起来，
    // 而且它和 iptv4.txt 一个重名的频道都没有（补不上线路），留着只会让频道列表
    // 里多出一堆点开就失败的卡。
    lives: [
      {
        name: '公开直播源·IPv4（txt）',
        type: 0,
        url: 'https://live.zbds.top/tv/iptv4.txt'
      }
    ],
    // 首页内容位。写在这里的行优先于「每个源一条最近更新」的默认行为，
    // 让首启就有几行带分类的内容，而不是五条一模一样的「最近更新」。
    // typeId 用的是苹果CMS v10 的默认分类 id（6=动作片、13=国产剧、42=日本动漫），
    // 2026-11-23 在对应源上逐条验证过 20 条有内容。
    tvboxDesktop: {
      home: {
        sections: [
          { title: '电影 · 动作片', site: 'ffzy', typeId: 6 },
          { title: '电视剧 · 国产剧', site: 'wujin', typeId: 13 },
          { title: '动漫 · 日本', site: 'hhzy', typeId: 42 },
          { title: '综艺 · 最近更新', site: 'apibd' },
          { title: '电影 · 最近更新', site: 'dyttzyw' }
        ]
      }
    }
  }
}

/**
 * 饭太硬导航（https://www.xn--sss604efuw.net/）里「王二小 / 牛二」接口的直播部分。
 *
 * 该站点给的订阅全部是 Spider 配置（站点 api 为 csp_*，依赖 jar），桌面端跑不了；
 * 但配置里的直播源是普通 m3u / php 接口，桌面端可以直接用。
 * 2026-11-20 实测两条都能拉到 m3u（央视频道 + 地方台）。
 */
const FANTAIYING_LIVE: SourcePreset = {
  id: 'fantaiying-live',
  name: '饭太硬导航 · 直播源（2 路）',
  desc: '从饭太硬导航的「王二小」接口里拆出的 2 条直播源，实测可拉取。该站点的点播站点依赖 Spider，桌面端无法播放，所以这里只保留能用的直播部分。',
  siteCount: 0,
  liveCount: 2,
  config: {
    format: 'tvbox-desktop/1',
    name: '饭太硬导航 · 直播源',
    note: '来源：https://www.xn--sss604efuw.net/「王二小」接口里的 lives 字段。点播站点是 csp_* Spider，桌面端不支持，故只拆出直播。',
    sites: [],
    lives: [
      {
        name: 'Kimentanm（m3u）',
        type: 0,
        url: 'https://down.nigx.cn/raw.githubusercontent.com/Kimentanm/aptv/master/m3u/iptv.m3u'
      },
      {
        name: '综合直播（iptv.php）',
        type: 0,
        url: 'http://193.123.86.190:14888/TV/iptv.php'
      }
    ]
  }
}

export const SOURCE_PRESETS: SourcePreset[] = [PUBLIC_CMS, FANTAIYING_LIVE]

export function listPresets(): SourcePresetInfo[] {
  return SOURCE_PRESETS.map(({ id, name, desc, siteCount, liveCount }) => ({
    id,
    name,
    desc,
    siteCount,
    liveCount
  }))
}

/** 把预设注册成配置源：远程订阅直接登记地址，本地快照先落到数据目录 */
export async function addPreset(id: string): Promise<ConfigSource> {
  const preset = SOURCE_PRESETS.find((p) => p.id === id)
  if (!preset) throw new Error('没有这个内置订阅')

  const existing = await listSources()

  if (preset.url) {
    if (existing.some((s) => s.url === preset.url)) throw new Error('这个内置订阅已经添加过了')
    return addSource({ name: preset.name, url: preset.url, kind: 'url' })
  }

  if (!preset.config) throw new Error('这个内置订阅没有可用的配置内容')

  const file = writePresetFile(preset)
  await writeStore(CONTENT_FLAG(preset.id), contentHash(preset.config))

  const already = existing.find((s) => s.url === file)
  if (already) throw new Error('这个内置订阅已经添加过了')
  return addSource({ name: preset.name, url: file, kind: 'file' })
}

function presetFilePath(id: string): string {
  const dir = join(app.getPath('userData'), 'presets')
  mkdirSync(dir, { recursive: true })
  return join(dir, `${id}.json`)
}

function contentHash(config: unknown): string {
  return createHash('sha1').update(JSON.stringify(config)).digest('hex')
}

/** 把预设内容写到数据目录，返回文件路径 */
function writePresetFile(preset: SourcePreset): string {
  if (!preset.config) throw new Error('这个内置订阅没有可用的配置内容')
  const file = presetFilePath(preset.id)
  writeFileSync(file, JSON.stringify(preset.config, null, 2), 'utf8')
  return file
}

/** 首启自动装的订阅：公开 CMS 站 + 饭太硬导航拆出的直播源 */
const BUNDLED_PRESET_IDS = ['public-cms', 'fantaiying-live']

/**
 * 内置订阅的内容更新。
 *
 * 预设里的站点会换（失效的删掉、新验证的加上），已经添加过这个订阅的用户
 * 也应该跟着更新，而不是永远停在安装时的快照。
 *
 * 只处理「仍指向内置快照文件」的那一条：用户删掉的不会重新长出来，
 * 手工改过地址的也不会被覆盖。
 */
export async function refreshBundledPresets(): Promise<void> {
  const existing = await listSources()
  for (const id of BUNDLED_PRESET_IDS) {
    const preset = SOURCE_PRESETS.find((p) => p.id === id)
    if (!preset?.config) continue
    const source = existing.find((s) => s.url === presetFilePath(id))
    if (!source) continue
    const hash = contentHash(preset.config)
    if ((await readStore<string>(CONTENT_FLAG(id), '')) === hash) continue
    try {
      writePresetFile(preset)
      await writeStore(CONTENT_FLAG(id), hash)
      await syncSource(source.id)
      console.log(`[presets] 内置订阅 ${id} 已更新到最新内容`)
    } catch (err) {
      console.warn(`[presets] 更新内置订阅 ${id} 失败：`, err)
    }
  }
}

/**
 * 首启把内置订阅装好，让打包版「装完即用」。
 *
 * 只在一个配置源都没有的时候执行 —— 用户自己删光了就不该再冒出来。
 * 装上之后立刻同步一次，这样首屏的「影视源」和「电视直播」就有数据，
 * 不用等用户手动点「同步配置」。
 *
 * 只带**订阅源**，不带设置：API Key、外部播放器路径、收藏与观看历史
 * 都属于使用者的个人数据，绝不能跟着安装包发出去。
 *
 * 用一个标志位记住「已经送过了」：用户之后自己把源删光、重启，不会又长回来。
 */
export async function ensureBundledSources(): Promise<boolean> {
  if (SOURCE_PRESETS.length === 0) return false
  if (await readStore<boolean>(BUNDLED_FLAG, false)) return false
  const existing = await listSources()
  if (existing.length) {
    await writeStore(BUNDLED_FLAG, true)
    return false
  }
  let added = false
  for (const id of BUNDLED_PRESET_IDS) {
    try {
      const source = await addPreset(id)
      await syncSource(source.id)
      added = true
    } catch (err) {
      // 单个订阅失败不影响另一个，也不拦住应用启动
      console.error(`[presets] 首启写入内置订阅 ${id} 失败：`, err)
    }
  }
  await writeStore(BUNDLED_FLAG, true)
  return added
}

