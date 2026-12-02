import { randomBytes } from 'node:crypto'

/**
 * 115 分享取直链所需的请求体加密（m115）。
 *
 * 115 在 2026-09 之后把 `webapi/share/downurl` 换成了 `proapi/app/share/downurl`，
 * 请求体要走这套自定义的 RSA + XOR 编码，返回体也要用同一个 key 解。
 * 算法对齐 115driver / elevengo 等开源实现：RSA 只是用固定模数做一次模幂，
 * 真正的混淆在 16 字节随机 key 的 XOR 上。
 */

const N = BigInt(
  '0x8686980c0f5a24c4b9d43020cd2c22703ff3f450756529058b1cf88f09b86021' +
    '36477198a6e2683149659bd122c33592fdb5ad47944ad1ea4d36c6b172aad633' +
    '8c3bb6ac6227502d010993ac967d1aef00f0c8e038de2e4d3bc2ec368af2e9f1' +
    '0a6f1eda4f7262f136420c07c331b871bf139f74f3010e3c4fe57df3afb71683'
)
const E = 65537n
const KEY_LENGTH = 128

const XOR_KEY_SEED = [
  0xf0, 0xe5, 0x69, 0xae, 0xbf, 0xdc, 0xbf, 0x8a, 0x1a, 0x45, 0xe8, 0xbe, 0x7d, 0xa6, 0x73, 0xb8,
  0xde, 0x8f, 0xe7, 0xc4, 0x45, 0xda, 0x86, 0xc4, 0x9b, 0x64, 0x8b, 0x14, 0x6a, 0xb4, 0xf1, 0xaa,
  0x38, 0x01, 0x35, 0x9e, 0x26, 0x69, 0x2c, 0x86, 0x00, 0x6b, 0x4f, 0xa5, 0x36, 0x34, 0x62, 0xa6,
  0x2a, 0x96, 0x68, 0x18, 0xf2, 0x4a, 0xfd, 0xbd, 0x6b, 0x97, 0x8f, 0x4d, 0x8f, 0x89, 0x13, 0xb7,
  0x6c, 0x8e, 0x93, 0xed, 0x0e, 0x0d, 0x48, 0x3e, 0xd7, 0x2f, 0x88, 0xd8, 0xfe, 0xfe, 0x7e, 0x86,
  0x50, 0x95, 0x4f, 0xd1, 0xeb, 0x83, 0x26, 0x34, 0xdb, 0x66, 0x7b, 0x9c, 0x7e, 0x9d, 0x7a, 0x81,
  0x32, 0xea, 0xb6, 0x33, 0xde, 0x3a, 0xa9, 0x59, 0x34, 0x66, 0x3b, 0xaa, 0xba, 0x81, 0x60, 0x48,
  0xb9, 0xd5, 0x81, 0x9c, 0xf8, 0x6c, 0x84, 0x77, 0xff, 0x54, 0x78, 0x26, 0x5f, 0xbe, 0xe8, 0x1e,
  0x36, 0x9f, 0x34, 0x80, 0x5c, 0x45, 0x2c, 0x9b, 0x76, 0xd5, 0x1b, 0x8f, 0xcc, 0xc3, 0xb8, 0xf5
]
const XOR_CLIENT_KEY = [0x78, 0x06, 0xad, 0x4c, 0x33, 0x86, 0x5d, 0x18, 0x4c, 0x01, 0x3f, 0x46]

export function generateKey(): Buffer {
  return randomBytes(16)
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let value = base % mod
  let power = exp
  while (power > 0n) {
    if (power & 1n) result = (result * value) % mod
    value = (value * value) % mod
    power >>= 1n
  }
  return result
}

function bytesToBigInt(bytes: Buffer): bigint {
  let value = 0n
  for (const byte of bytes) value = (value << 8n) + BigInt(byte)
  return value
}

function bigIntToBytes(value: bigint, length: number): Buffer {
  const out = Buffer.alloc(length)
  let current = value
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = Number(current & 0xffn)
    current >>= 8n
  }
  return out
}

function bigIntToMinimalBytes(value: bigint): Buffer {
  const out: number[] = []
  let current = value
  while (current > 0n) {
    out.unshift(Number(current & 0xffn))
    current >>= 8n
  }
  return Buffer.from(out)
}

function rsaEncryptSlice(input: Buffer): Buffer {
  const padSize = KEY_LENGTH - input.length - 3
  const block = Buffer.alloc(KEY_LENGTH)
  block[0] = 0
  block[1] = 2
  const random = randomBytes(padSize)
  for (let i = 0; i < padSize; i += 1) block[2 + i] = (random[i] % 0xff) + 0x01
  block[padSize + 2] = 0
  input.copy(block, padSize + 3)
  return bigIntToBytes(modPow(bytesToBigInt(block), E, N), KEY_LENGTH)
}

function rsaEncrypt(input: Buffer): Buffer {
  const chunks: Buffer[] = []
  for (let i = 0; i < input.length; i += KEY_LENGTH - 11) {
    chunks.push(rsaEncryptSlice(input.subarray(i, i + KEY_LENGTH - 11)))
  }
  return Buffer.concat(chunks)
}

function rsaDecryptSlice(input: Buffer): Buffer {
  const data = bigIntToMinimalBytes(modPow(bytesToBigInt(input), E, N))
  const start = data.findIndex((byte, index) => index > 0 && byte === 0)
  return start >= 0 ? data.subarray(start + 1) : Buffer.alloc(0)
}

function rsaDecrypt(input: Buffer): Buffer {
  const chunks: Buffer[] = []
  for (let i = 0; i < input.length; i += KEY_LENGTH) {
    chunks.push(rsaDecryptSlice(input.subarray(i, i + KEY_LENGTH)))
  }
  return Buffer.concat(chunks)
}

function xorDeriveKey(seed: Buffer, size: number): Buffer {
  const key = Buffer.alloc(size)
  for (let i = 0; i < size; i += 1) {
    key[i] = ((seed[i] + XOR_KEY_SEED[size * i]) & 0xff) ^ XOR_KEY_SEED[size * (size - i - 1)]
  }
  return key
}

function xorTransform(data: Buffer, key: Buffer): void {
  const mod = data.length % 4
  for (let i = 0; i < data.length; i += 1) {
    const keyIndex = i < mod ? i % key.length : (i - mod) % key.length
    data[i] ^= key[keyIndex]
  }
}

export function encode115(input: string, key: Buffer = generateKey()): string {
  const body = Buffer.from(input, 'utf8')
  const buf = Buffer.concat([key, body])
  const tail = buf.subarray(16)
  xorTransform(tail, xorDeriveKey(key, 4))
  tail.reverse()
  xorTransform(tail, Buffer.from(XOR_CLIENT_KEY))
  return rsaEncrypt(buf).toString('base64')
}

export function decode115(input: string, key: Buffer): string {
  const data = rsaDecrypt(Buffer.from(input, 'base64'))
  const output = Buffer.from(data.subarray(16))
  xorTransform(output, xorDeriveKey(data.subarray(0, 16), 12))
  output.reverse()
  xorTransform(output, xorDeriveKey(key, 4))
  return output.toString('utf8')
}
