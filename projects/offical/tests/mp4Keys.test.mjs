import assert from 'node:assert/strict'
import test from 'node:test'
import {deflateSync, inflateSync} from 'node:zlib'
import {inspectMaterialKeys, updateMaterialKeys} from '../src/preview/player/mp4Keys.ts'

function box(type, data, extended = false) {
  const header = Buffer.alloc(extended ? 16 : 8)
  header.writeUInt32BE(extended ? 1 : header.length + data.length)
  header.write(type, 4, 4, 'latin1')
  if (extended) header.writeBigUInt64BE(BigInt(header.length + data.length), 8)
  return Buffer.concat([header, data])
}

function fixture({front = false, wide = false, marker = true} = {}) {
  const config = {
    effect: [
      {effectTag: 'text_key', effectType: 'txt', fontColor: '#123456', fontSize: 16, effectId: 1},
      {effectTag: 'image_key', effectType: 'img', effectId: 2},
    ],
    datas: [{frameIndex: 0, data: [{effectId: 1, renderFrame: [0, 0, 10, 10]}]}],
  }
  const packed = deflateSync(Buffer.from(JSON.stringify(config))).toString('base64')
  const content = marker ? 'yyeffectmp4json[[' + packed + ']]yyeffectmp4json' : 'no metadata'
  const data = box('data', Buffer.concat([Buffer.alloc(8), Buffer.from(content)]), wide)
  const metadata = box('udta', box('meta', Buffer.concat([Buffer.alloc(4), box('ilst', box('item', data))])))
  const makeMovie = offset => {
    const table = Buffer.alloc(wide ? 16 : 12)
    table.writeUInt32BE(1, 4)
    if (wide) table.writeBigUInt64BE(BigInt(offset), 8)
    else table.writeUInt32BE(offset, 8)
    return box('moov', Buffer.concat([box('trak', box('stbl', box(wide ? 'co64' : 'stco', table))), metadata]), wide)
  }
  const ftyp = box('ftyp', Buffer.from('isom'))
  const media = box('mdat', Buffer.from([1, 2, 3, 4, 5, 6]))
  const mediaStart = ftyp.length + (front ? makeMovie(0).length : 0)
  const movie = makeMovie(mediaStart + 8)
  const original = Buffer.concat(front ? [ftyp, movie, media] : [ftyp, media, movie])
  return {original, mediaStart, media, config}
}

test('reads embedded text styling and leaves missing style values unset', async () => {
  const {original} = fixture()
  assert.deepEqual(await inspectMaterialKeys(new Blob([original])), [
    {key: 'text_key', type: 'txt', color: '#123456', fontSize: 16},
    {key: 'image_key', type: 'img', color: null, fontSize: null},
  ])
})

for (const front of [false, true]) {
  for (const wide of [false, true]) {
    test('renames keys and preserves the media in place (front=' + front + ', wide=' + wide + ')', async () => {
      const {original, mediaStart, media} = fixture({front, wide})
      const input = new Blob([original])
      const changes = new Map([
        ['text_key', '新的文字_Key_with_a_longer_name'],
        ['image_key', 'other_image'],
      ])
      const {output, relocated} = await updateMaterialKeys(input, changes)
      const saved = Buffer.from(await output.arrayBuffer())
      assert.equal(relocated, front)
      assert.equal(output.type, 'video/mp4')
      assert.deepEqual(saved.subarray(mediaStart, mediaStart + media.length), media)
      assert.deepEqual(Buffer.from(await input.arrayBuffer()), original)
      assert.deepEqual(await inspectMaterialKeys(output), [
        {key: '新的文字_Key_with_a_longer_name', type: 'txt', color: '#123456', fontSize: 16},
        {key: 'other_image', type: 'img', color: null, fontSize: null},
      ])
    })
  }
}

test('rejects conflicting, blank, missing and unchanged key edits', async () => {
  const input = new Blob([fixture().original])
  await assert.rejects(updateMaterialKeys(input, new Map([['text_key', 'image_key']])), /Key 重名/)
  await assert.rejects(updateMaterialKeys(input, new Map([['text_key', ' ']])), /不能为空/)
  await assert.rejects(updateMaterialKeys(input, new Map([['absent', 'replacement']])), /不在当前素材/)
  await assert.rejects(updateMaterialKeys(input, new Map([['text_key', 'text_key']])), /没有需要保存/)
  const {output} = await updateMaterialKeys(
    input,
    new Map([
      ['text_key', 'image_key'],
      ['image_key', 'text_key'],
    ]),
  )
  assert.deepEqual(
    (await inspectMaterialKeys(output)).map(item => item.key),
    ['image_key', 'text_key'],
  )
})

test('updates text defaults alone; blank inputs remove only the corresponding fields', async () => {
  const {original, config, mediaStart, media} = fixture()
  const styleOnly = await updateMaterialKeys(
    new Blob([original]),
    new Map(),
    new Map([[0, {color: '33AA77', fontSize: '22'}]]),
  )
  const raw = Buffer.from(await styleOnly.output.arrayBuffer())
  assert.deepEqual(raw.subarray(mediaStart, mediaStart + media.length), media)
  assert.deepEqual(await inspectMaterialKeys(styleOnly.output), [
    {key: 'text_key', type: 'txt', color: '#33aa77', fontSize: 22},
    {key: 'image_key', type: 'img', color: null, fontSize: null},
  ])

  const changes = new Map([['text_key', 'new_text']])
  const cleared = await updateMaterialKeys(styleOnly.output, changes, new Map([[0, {color: '', fontSize: ''}]]))
  assert.deepEqual(await inspectMaterialKeys(cleared.output), [
    {key: 'new_text', type: 'txt', color: null, fontSize: null},
    {key: 'image_key', type: 'img', color: null, fontSize: null},
  ])
  const bytes = Buffer.from(await cleared.output.arrayBuffer()).toString('latin1')
  const payload = bytes.split('yyeffectmp4json[[')[1].split(']]yyeffectmp4json')[0]
  const actual = JSON.parse(inflateSync(Buffer.from(payload, 'base64')).toString('utf8'))
  const expected = structuredClone(config)
  expected.effect[0] = {effectTag: 'new_text', effectType: 'txt', effectId: 1}
  assert.deepEqual(actual, expected)
})

test('rejects invalid styles and edits to image styles', async () => {
  const input = new Blob([fixture().original])
  const noRenames = new Map()
  await assert.rejects(updateMaterialKeys(input, noRenames, new Map([[0, {color: '#123'}]])), /十六进制/)
  for (const fontSize of ['0', '-10', '14.5', '1e2']) {
    await assert.rejects(updateMaterialKeys(input, noRenames, new Map([[0, {fontSize}]])), /大于 0 的整数/)
  }
  await assert.rejects(updateMaterialKeys(input, noRenames, new Map([[1, {fontSize: '16'}]])), /只有文字元素/)
})

test('rejects ordinary, truncated and fragmented MP4s before editing', async () => {
  const {original} = fixture()
  await assert.rejects(inspectMaterialKeys(new Blob([fixture({marker: false}).original])), /没有内嵌 YYEVA/)
  await assert.rejects(inspectMaterialKeys(new Blob([original.subarray(0, -1)])), /结构不完整/)
  await assert.rejects(inspectMaterialKeys(new Blob([original, box('moof', Buffer.alloc(0))])), /暂不支持分片/)
})
