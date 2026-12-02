import { BrowserWindow, safeStorage, session } from 'electron'
import type { PanAccountStatus, PanLoginResult, PanProvider } from '@shared/types'
import { DEFAULT_UA } from '../http'
import { clearDynamicHeaders } from '../streamResolve'
import { readStore, writeStore } from '../store'

/**
 * 网盘账号。
 *
 * 夸克/115 都没有给第三方开放「账号密码换 token」的接口，网页登录还带验证码/风控，
 * 硬做密码登录既不稳定也有账号风险。所以这里走官方登录页：
 * 弹一个独立窗口，用户在官方页面上扫码或输手机号验证码，登录成功后自动抓 Cookie，
 * 只保存在本机（safeStorage 加密），界面上不需要填任何 Cookie。
 *
 * 想手动填凭证的用户，也留了「粘贴登录凭证」的入口。
 */

const STORE = 'netdisk-vault'
const LOGIN_TIMEOUT = 5 * 60 * 1000

const PROVIDERS: PanProvider[] = ['quark', '115']

const LOGIN_URL: Record<PanProvider, string> = {
  quark: 'https://pan.quark.cn/',
  '115': 'https://115.com/?ct=login&ac=qr'
}

const PROVIDER_NAME: Record<PanProvider, string> = {
  quark: '夸克网盘',
  '115': '115 网盘'
}

interface Account {
  cookie: string
  savedAt: number
}

type Accounts = Partial<Record<PanProvider, Account>>

interface Vault {
  v: 1
  enc: 'safe' | 'b64'
  data: string
}

let accountsPromise: Promise<Accounts> | null = null

function pack(accounts: Accounts): Vault {
  const text = JSON.stringify(accounts)
  if (safeStorage.isEncryptionAvailable()) {
    return { v: 1, enc: 'safe', data: safeStorage.encryptString(text).toString('base64') }
  }
  return { v: 1, enc: 'b64', data: Buffer.from(text, 'utf8').toString('base64') }
}

function unpack(vault: Vault | null): Accounts {
  if (!vault?.data) return {}
  try {
    const text =
      vault.enc === 'safe'
        ? safeStorage.decryptString(Buffer.from(vault.data, 'base64'))
        : Buffer.from(vault.data, 'base64').toString('utf8')
    const parsed = JSON.parse(text) as Accounts
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function loadAccounts(): Promise<Accounts> {
  if (!accountsPromise) {
    accountsPromise = readStore<Vault | null>(STORE, null).then(unpack)
  }
  return accountsPromise
}

async function saveAccounts(accounts: Accounts): Promise<void> {
  accountsPromise = Promise.resolve(accounts)
  writeStore(STORE, pack(accounts))
}

async function saveAccount(provider: PanProvider, cookie: string): Promise<void> {
  const accounts = await loadAccounts()
  accounts[provider] = { cookie, savedAt: Date.now() }
  await saveAccounts(accounts)
}

/**
 * 网盘接口会通过 Set-Cookie 刷新会话 Cookie（夸克的 `__puus` 尤其重要：
 * CDN 只认最新值，拿旧的直接 412）。每个接口响应都要把新值合并回本地凭证。
 */
export async function mergePanCookies(
  provider: PanProvider,
  setCookies: string[]
): Promise<void> {
  if (!setCookies.length) return
  const accounts = await loadAccounts()
  const account = accounts[provider]
  if (!account?.cookie) return

  const jar = new Map<string, string>()
  for (const part of account.cookie.split(';')) {
    const at = part.indexOf('=')
    if (at > 0) jar.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
  }

  let changed = false
  for (const raw of setCookies) {
    const first = raw.split(';')[0]
    const at = first.indexOf('=')
    if (at <= 0) continue
    const name = first.slice(0, at).trim()
    const value = first.slice(at + 1).trim()
    if (!name) continue
    if (jar.get(name) !== value) {
      jar.set(name, value)
      changed = true
    }
  }
  if (!changed) return

  account.cookie = [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  await saveAccounts(accounts)
}

/** 给解析服务用：拿到明文 Cookie，找不到就提示去登录 */
export async function getPanCookie(provider: PanProvider): Promise<string> {
  const accounts = await loadAccounts()
  const account = accounts[provider]
  if (!account?.cookie) {
    throw new Error(`请先在「网盘」页登录${PROVIDER_NAME[provider]}`)
  }
  return account.cookie
}

export async function panStatus(): Promise<PanAccountStatus[]> {
  const accounts = await loadAccounts()
  return PROVIDERS.map((provider) => ({
    provider,
    loggedIn: Boolean(accounts[provider]?.cookie),
    savedAt: accounts[provider]?.savedAt ?? 0
  }))
}

function cookieDomainOk(provider: PanProvider, domain: string): boolean {
  const host = domain.replace(/^\./, '')
  if (provider === 'quark') return host.endsWith('quark.cn')
  return host.endsWith('115.com') || host.endsWith('115cdn.com')
}

function hasLoginCookie(provider: PanProvider, cookies: Array<{ name: string; value: string }>): boolean {
  const jar = new Map(cookies.map((c) => [c.name, c.value]))
  if (provider === 'quark') {
    return Boolean(jar.get('__puus') || (jar.get('__pus') && jar.get('__uid')))
  }
  return Boolean(jar.get('UID') && jar.get('SEID'))
}

/**
 * 打开官方登录页并等待登录完成。
 * 轮询独立分区的 Cookie：一旦出现会话 Cookie 就把它收下来并关窗。
 */
export async function loginPan(
  provider: PanProvider,
  parent: BrowserWindow | null
): Promise<PanLoginResult> {
  if (!PROVIDERS.includes(provider)) throw new Error('未知的网盘类型')

  const partition = `persist:panlogin-${provider}`
  const ses = session.fromPartition(partition)
  // 每次登录都从干净状态开始，避免上一任账号的残留 Cookie 被误判成已登录
  await ses.clearStorageData({ storages: ['cookies', 'localstorage'] }).catch(() => undefined)
  ses.setUserAgent(DEFAULT_UA, 'zh-CN,zh;q=0.9')

  const win = new BrowserWindow({
    width: 460,
    height: 760,
    parent: parent ?? undefined,
    modal: false,
    show: true,
    title: `登录${PROVIDER_NAME[provider]}`,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      partition,
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.setMenuBarVisibility(false)
  void win.loadURL(LOGIN_URL[provider])

  return new Promise<PanLoginResult>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | null = null
    const startedAt = Date.now()

    const finish = (result: PanLoginResult): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (!win.isDestroyed()) win.close()
      resolve(result)
    }

    win.on('closed', () => finish({ ok: false, canceled: true }))

    const tick = async (): Promise<void> => {
      if (settled) return
      if (Date.now() - startedAt > LOGIN_TIMEOUT) {
        finish({ ok: false, error: '登录超时，请重试' })
        return
      }
      try {
        const all = await ses.cookies.get({})
        const picked = all.filter((c) => cookieDomainOk(provider, c.domain ?? ''))
        if (picked.length && hasLoginCookie(provider, picked)) {
          const cookie = picked.map((c) => `${c.name}=${c.value}`).join('; ')
          await saveAccount(provider, cookie)
          finish({ ok: true })
          return
        }
      } catch {
        // 读取失败就等下一轮
      }
      timer = setTimeout(() => void tick(), 1500)
    }
    timer = setTimeout(() => void tick(), 1200)
  })
}

export async function logoutPan(provider: PanProvider): Promise<PanAccountStatus[]> {
  const accounts = await loadAccounts()
  delete accounts[provider]
  await saveAccounts(accounts)
  // 清掉会话层里可能残留的网盘 Cookie（play 地址的 CDN 请求会用到）
  clearDynamicHeaders()
  const ses = session.fromPartition(`persist:panlogin-${provider}`)
  await ses.clearStorageData({ storages: ['cookies', 'localstorage'] }).catch(() => undefined)
  return panStatus()
}

/** 手动粘贴凭证：兼容整段 Cookie，或只给关键字段 */
export async function setPanCookie(provider: PanProvider, raw: string): Promise<PanAccountStatus[]> {
  const cookie = String(raw ?? '')
    .trim()
    .replace(/[\r\n]+/g, '; ')
    .replace(/;\s*;/g, ';')
    .replace(/;\s*$/, '')
  if (!cookie) throw new Error('登录凭证为空')

  const valid =
    provider === 'quark'
      ? /(^|;\s*)(__puus|__pus|__uid)=/.test(cookie)
      : /(^|;\s*)(UID|SEID)=/.test(cookie)
  if (!valid) {
    throw new Error(
      provider === 'quark'
        ? '这串内容里没有夸克登录字段（__puus），请重新复制'
        : '这串内容里没有 115 登录字段（UID/SEID），请重新复制'
    )
  }

  await saveAccount(provider, cookie)
  return panStatus()
}
