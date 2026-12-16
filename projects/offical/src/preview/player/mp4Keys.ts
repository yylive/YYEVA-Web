const opening = new TextEncoder().encode('yyeffectmp4json[[')
const closing = new TextEncoder().encode(']]yyeffectmp4json')
const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'udta', 'meta', 'ilst', 'dinf'])
const unsupported = new Set(['moof', 'mvex', 'mfra', 'sidx', 'ssix', 'saio', 'iloc', 'cmov'])
const maxMetadataBytes = 64 * 1024 * 1024

type Box = {type: string; start: number; end: number; header: number; toEnd: boolean}
type Effect = {effectTag: string; effectType?: unknown; fontColor?: unknown; fontSize?: unknown}
type Config = {effect: Effect[]; [key: string]: unknown}

export type KeyDetails = {key: string; type: string | null; color: string | null; fontSize: number | null}
export type TextStyleDraft = {color?: string; fontSize?: string}

export function isTextEffect(type: unknown) {
  return type === 'txt' || type === 'text'
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function readBox(view: DataView, start: number, limit: number, offset = start): Box {
  check(limit - start >= 8 && view.byteLength - offset >= 8, 'MP4 文件结构不完整。')
  const declared = view.getUint32(offset)
  const type = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset + 4, 4))
  const header = declared === 1 ? 16 : 8
  check(view.byteLength - offset >= header, 'MP4 文件结构不完整。')
  const size = header === 16 ? Number(view.getBigUint64(offset + 8)) : declared || limit - start
  check(Number.isSafeInteger(size) && size >= header && size <= limit - start, 'MP4 文件结构不完整。')
  check(!unsupported.has(type), '暂不支持分片 MP4 或含有额外偏移索引的 MP4。')
  return {type, start, end: start + size, header, toEnd: declared === 0}
}

function findMarker(bytes: Uint8Array, marker: Uint8Array, start = 0) {
  for (let i = bytes.indexOf(marker[0], start); i >= 0; i = bytes.indexOf(marker[0], i + 1)) {
    if (i + marker.length > bytes.length) break
    if (marker.every((value, j) => bytes[i + j] === value)) return i
  }
  return -1
}

async function unpack(bytes: Uint8Array<ArrayBuffer>) {
  check(typeof DecompressionStream === 'function', '当前浏览器无法读取压缩配置，请使用新版 Chrome、Edge 或 Safari。')
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const decoder = new TextDecoder('utf-8', {fatal: true})
  const parts: string[] = []
  let size = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.byteLength
      check(size <= maxMetadataBytes, '素材配置过大，无法在浏览器内处理。')
      parts.push(decoder.decode(value, {stream: true}))
    }
    parts.push(decoder.decode())
  } catch {
    await reader.cancel().catch(() => {})
    throw new Error('素材配置损坏或解压后过大，无法读取。')
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(parts.join('')) as unknown
  } catch {
    throw new Error('素材配置不是有效的 JSON。')
  }
}

async function readMaterial(file: Blob) {
  const roots: Box[] = []
  for (let start = 0; start < file.size; ) {
    check(roots.length < 4096, 'MP4 文件块过多，无法在浏览器内处理。')
    const header = new DataView(await file.slice(start, start + 16).arrayBuffer())
    const box = readBox(header, start, file.size, 0)
    roots.push(box)
    start = box.end
  }
  const movies = roots.filter(box => box.type === 'moov')
  const media = roots.filter(box => box.type === 'mdat')
  check(roots.some(box => box.type === 'ftyp') && movies.length === 1 && media.length, '无法识别为完整的 MP4 文件。')
  const movie = movies[0]
  check(movie.end - movie.start <= maxMetadataBytes, '素材元数据过大，无法在浏览器内处理。')
  const bytes = new Uint8Array(await file.slice(movie.start, movie.end).arrayBuffer())
  const view = new DataView(bytes.buffer)
  const markerStart = findMarker(bytes, opening)
  check(markerStart >= 0, '这个 MP4 没有内嵌 YYEVA 配置，无法检测或修改素材 Key。')
  const base64Start = markerStart + opening.length
  check(findMarker(bytes, opening, base64Start) < 0, '素材中存在多份 YYEVA 配置，暂不支持修改。')
  const base64End = findMarker(bytes, closing, base64Start)
  check(base64End >= 0, 'YYEVA 配置不完整。')
  const markerEnd = base64End + closing.length
  let chain: Box[] | undefined
  const tables: Box[] = []
  let count = 0

  function scan(parent: Box, parents: Box[]) {
    check(parents.length < 32, 'MP4 文件层级过深。')
    const payload = parent.start + parent.header
    const metadata = parent.type === 'meta'
    check(!metadata || (parent.end - payload >= 4 && view.getUint32(payload) === 0), '暂不支持此 MP4 元数据版本。')
    for (let start = payload + (metadata ? 4 : 0); start < parent.end; ) {
      check(++count <= 100000, '素材元数据含有过多文件块。')
      const box = readBox(view, start, parent.end)
      const path = [...parents, box]
      if (box.type === 'stco' || box.type === 'co64') tables.push(box)
      if (box.type === 'data' && markerStart >= start + box.header + 8 && markerEnd <= box.end) {
        const names = path.map(item => item.type)
        const hasUserData = names[1] === 'udta'
        const meta = hasUserData ? 2 : 1
        if (names.length === meta + 4 && names[meta] === 'meta' && names[meta + 1] === 'ilst') chain = path
      }
      if (containers.has(box.type) || parent.type === 'ilst') scan(box, path)
      start = box.end
    }
  }

  const localMovie = {...movie, start: 0, end: bytes.length}
  scan(localMovie, [localMovie])
  check(chain, 'YYEVA 配置不在受支持的 MP4 元数据位置。')
  check(tables.length > 0, '找不到此 MP4 的音视频采样位置。')
  for (const table of tables) {
    const start = table.start + table.header
    const width = table.type === 'co64' ? 8 : 4
    check(table.end - start >= 8 && view.getUint32(start) === 0, 'MP4 采样偏移表无效。')
    const count = view.getUint32(start + 4)
    check(table.end - start === 8 + count * width, 'MP4 采样偏移表长度无效。')
    for (let position = start + 8; position < table.end; position += width) {
      const offset = width === 8 ? Number(view.getBigUint64(position)) : view.getUint32(position)
      check(
        media.some(box => offset >= box.start + box.header && offset < box.end),
        'MP4 的采样位置超出本地媒体数据。',
      )
    }
  }

  const base64 = new TextDecoder().decode(bytes.subarray(base64Start, base64End))
  check(base64.length > 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(base64) && base64.length % 4 === 0, 'YYEVA 配置编码无效。')
  const binary = atob(base64)
  check(btoa(binary) === base64, 'YYEVA 配置编码无效。')
  const config = (await unpack(Uint8Array.from(binary, char => char.charCodeAt(0)))) as Config | null
  check(
    config && Array.isArray(config.effect) && config.effect.every(item => typeof item?.effectTag === 'string'),
    'YYEVA 动态元素配置无效。',
  )
  return {movie, roots, bytes, chain, markerStart, markerEnd, config}
}

export async function inspectMaterialKeys(file: Blob): Promise<KeyDetails[]> {
  const {config} = await readMaterial(file)
  return config.effect.map(item => ({
    key: item.effectTag,
    type: typeof item.effectType === 'string' ? item.effectType : null,
    color: typeof item.fontColor === 'string' && item.fontColor.length ? item.fontColor : null,
    fontSize: typeof item.fontSize === 'number' ? item.fontSize : null,
  }))
}

export function validateKeyChanges(keys: Iterable<string>, changes: ReadonlyMap<string, string>) {
  const existing = new Set(keys)
  const targets = new Set<string>()
  for (const [from, to] of changes) {
    check(existing.has(from), '有待修改的 Key 不在当前素材中。')
    check(to.trim().length > 0, '新 Key 不能为空。')
  }
  for (const key of existing) {
    const target = changes.get(key) ?? key
    check(!targets.has(target), 'Key 重名：' + target)
    targets.add(target)
  }
}

export function parseTextStyle(draft: TextStyleDraft) {
  const style: {fontColor?: string | null; fontSize?: number | null} = {}
  if (draft.color !== undefined) {
    const color = draft.color.trim()
    check(!color || /^#?[0-9a-f]{6}$/i.test(color), '默认颜色请输入 6 位十六进制颜色，例如 #336699。')
    style.fontColor = color ? '#' + color.replace(/^#/, '').toLowerCase() : null
  }
  if (draft.fontSize !== undefined) {
    const size = draft.fontSize.trim()
    const pixels = Number(size)
    check(
      !size || (/^[0-9]+$/.test(size) && Number.isSafeInteger(pixels) && pixels > 0),
      '默认字号请输入大于 0 的整数。',
    )
    style.fontSize = size ? pixels : null
  }
  return style
}

export async function updateMaterialKeys(
  file: Blob,
  changes: ReadonlyMap<string, string>,
  styles: ReadonlyMap<number, TextStyleDraft> = new Map(),
) {
  const {movie, roots, bytes, chain, markerStart, markerEnd, config} = await readMaterial(file)
  validateKeyChanges(
    config.effect.map(item => item.effectTag),
    changes,
  )
  let changed = false
  for (const [index, draft] of styles) {
    const effect = config.effect[index]
    check(Number.isInteger(index) && effect && isTextEffect(effect.effectType), '只有文字元素可以修改默认颜色和字号。')
    const style = parseTextStyle(draft)
    for (const field of ['fontColor', 'fontSize'] as const) {
      const value = style[field]
      if (value === undefined) continue
      if (value === null) {
        if (Object.hasOwn(effect, field)) {
          delete effect[field]
          changed = true
        }
      } else if (effect[field] !== value) {
        effect[field] = value
        changed = true
      }
    }
  }
  for (const effect of config.effect) {
    const key = changes.get(effect.effectTag)
    if (key === undefined || key === effect.effectTag) continue
    effect.effectTag = key
    changed = true
  }
  check(changed, '没有需要保存的素材修改。')
  check(typeof CompressionStream === 'function', '当前浏览器无法保存压缩配置，请使用新版 Chrome、Edge 或 Safari。')
  const json = JSON.stringify(config)
  const compressedStream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate'))
  const compressed = new Uint8Array(await new Response(compressedStream).arrayBuffer())
  const chunks: string[] = []
  for (let i = 0; i < compressed.length; i += 8192) {
    chunks.push(String.fromCharCode(...compressed.subarray(i, i + 8192)))
  }
  const base64 = btoa(chunks.join(''))
  const delta = base64.length + opening.length + closing.length - (markerEnd - markerStart)
  check(bytes.length + delta <= maxMetadataBytes, '修改后的素材元数据过大。')
  const updated = new Uint8Array(bytes.length + delta)
  updated.set(bytes.subarray(0, markerStart))
  updated.set(opening, markerStart)
  updated.set(new TextEncoder().encode(base64), markerStart + opening.length)
  updated.set(closing, markerEnd + delta - closing.length)
  updated.set(bytes.subarray(markerEnd), markerEnd + delta)
  const view = new DataView(updated.buffer)
  for (const box of chain) {
    const length = box.end - box.start + delta
    if (box.header === 16) view.setBigUint64(box.start + 8, BigInt(length))
    else view.setUint32(box.start, length)
  }

  // Reuse the original media slices so existing stco/co64 offsets stay valid.
  const relocated = delta !== 0 && movie.end !== file.size
  let output: Blob
  if (relocated) {
    check(
      roots.every(box => !box.toEnd),
      'MP4 末尾有不定长数据，无法安全地另存修改版。',
    )
    const freeHeader = bytes.slice(0, movie.header)
    freeHeader.set([102, 114, 101, 101], 4) // free
    const padding = new Uint8Array(bytes.length - movie.header)
    output = new Blob([file.slice(0, movie.start), freeHeader, padding, file.slice(movie.end), updated], {
      type: 'video/mp4',
    })
  } else {
    output = new Blob([file.slice(0, movie.start), updated, file.slice(movie.end)], {type: 'video/mp4'})
  }
  const verified = await readMaterial(output)
  check(JSON.stringify(verified.config) === json, '写入后的 YYEVA 配置未通过校验。')
  return {output, relocated}
}
