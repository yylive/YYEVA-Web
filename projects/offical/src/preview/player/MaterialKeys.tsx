import {DownloadOutlined, KeyOutlined, PlayCircleOutlined, UploadOutlined} from '@ant-design/icons'
import {Alert, Button, Input, Modal, Space, Spin, Table, Typography, theme} from 'antd'
import {type DragEvent, useEffect, useRef, useState} from 'react'
import {useVideoStore} from '../store/usePlayerStore'
import {
  type KeyDetails,
  type TextStyleDraft,
  inspectMaterialKeys,
  isTextEffect,
  parseTextStyle,
  updateMaterialKeys,
  validateKeyChanges,
} from './mp4Keys'

type Result = {file: File; relocated: boolean}
type Inspection = {file: File; details: KeyDetails[]} | {file: File; error: string}
const errorText = (error: unknown) => (error instanceof Error ? error.message : '处理素材失败，请重试。')
const hasFiles = (data: DataTransfer) => data.types.includes('Files') || data.files.length > 0

function saveMp4(file: File) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function MaterialKeys() {
  const {token} = theme.useToken()
  const {video, setVideo} = useVideoStore()
  const previewFile = video.videoUrl instanceof File ? video.videoUrl : undefined
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File>()
  const [inspection, setInspection] = useState<Inspection>()
  const [changes, setChanges] = useState(new Map<string, string>())
  const [styles, setStyles] = useState(new Map<number, TextStyleDraft>())
  const [result, setResult] = useState<Result>()
  const [action, setAction] = useState<'save' | 'preview'>()
  const [actionError, setActionError] = useState<string>()
  const [feedback, setFeedback] = useState<string>()
  const [dragging, setDragging] = useState(false)
  const [fileError, setFileError] = useState<string>()
  const fileInput = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)
  const lastPreview = useRef<File>()

  function selectFile(next: File) {
    setFile(next)
    setFileError(undefined)
    setChanges(new Map())
    setStyles(new Map())
    setResult(undefined)
    setActionError(undefined)
    setFeedback(undefined)
  }

  function acceptFiles(files: FileList | null) {
    if (action || !files?.length) return
    if (files.length !== 1) {
      setFileError('每次只能选择一个 MP4 文件。')
      return
    }
    const next = files[0]
    if (!/\.mp4$/i.test(next.name) && next.type !== 'video/mp4') {
      setFileError('请选择 MP4 文件。')
      return
    }
    selectFile(next)
  }

  function resetDrag() {
    dragDepth.current = 0
    setDragging(false)
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    if (action) return
    dragDepth.current += 1
    setDragging(true)
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!dragDepth.current) return
    event.stopPropagation()
    dragDepth.current -= 1
    if (!dragDepth.current) setDragging(false)
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = action ? 'none' : 'copy'
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    resetDrag()
    acceptFiles(event.dataTransfer.files)
  }

  function closePanel() {
    resetDrag()
    setOpen(false)
  }

  useEffect(() => {
    if (previewFile && previewFile !== lastPreview.current) selectFile(previewFile)
  }, [previewFile])

  useEffect(() => {
    if (!file || !open) return
    let current = true
    inspectMaterialKeys(file).then(
      details => current && setInspection({file, details}),
      error => current && setInspection({file, error: errorText(error)}),
    )
    return () => {
      current = false
    }
  }, [file, open])

  const active = inspection?.file === file ? inspection : undefined
  const details = active && 'details' in active ? active.details : []
  let validationError: string | undefined
  try {
    validateKeyChanges(details.map(item => item.key), changes)
    for (const [index, draft] of styles) {
      try {
        parseTextStyle(draft)
      } catch (error) {
        throw new Error((details[index]?.key || '第 ' + (index + 1) + ' 行') + '：' + errorText(error))
      }
    }
  } catch (error) {
    validationError = errorText(error)
  }
  const disabled = (!changes.size && !styles.size) || !!validationError || !!action

  async function process(nextAction: 'save' | 'preview') {
    if (!file || disabled) return
    setAction(nextAction)
    setActionError(undefined)
    setFeedback(undefined)
    try {
      let generated = result
      if (!generated) {
        const {output, relocated} = await updateMaterialKeys(file, changes, styles)
        const name = file.name.replace(/\.mp4$/i, '') + '_keys.mp4'
        generated = {file: new File([output], name, {type: 'video/mp4'}), relocated}
        setResult(generated)
      }
      if (nextAction === 'save') {
        saveMp4(generated.file)
        setFeedback('已开始下载：' + generated.file.name)
      } else {
        // Carry existing preview values over only if they belong to this material.
        const previous = video.videoUrl === file || video.videoUrl === lastPreview.current ? video.effects : undefined
        const values = new Map(
          Object.entries(previous ?? {}).flatMap(([key, value]) =>
            details.some(item => item.key === key) ? [[changes.get(key) ?? key, value] as const] : [],
          ),
        )
        for (const index of styles.keys()) {
          const key = details[index].key
          const target = changes.get(key) ?? key
          const value = values.get(target)
          const text = typeof value === 'object' && value && 'text' in value ? value.text : value
          // Use the material defaults when previewing edited styles.
          values.set(target, typeof text === 'string' && text.trim() ? text : '示例文字')
        }
        lastPreview.current = generated.file
        setVideo({...video, videoUrl: generated.file, hevcUrl: undefined, videoID: null, useMetaData: true, effects: Object.fromEntries(values)})
        closePanel()
      }
    } catch (error) {
      setActionError(errorText(error))
    } finally {
      setAction(undefined)
    }
  }

  function editKey(key: string, value: string) {
    setChanges(previous => {
      const next = new Map(previous)
      if (key === value) next.delete(key)
      else next.set(key, value)
      return next
    })
    resetResult()
  }

  function editStyle(index: number, field: keyof TextStyleDraft, value: string, original: string) {
    setStyles(previous => {
      const next = new Map(previous)
      const draft = {...next.get(index)}
      if (value === original) delete draft[field]
      else draft[field] = value
      if (Object.keys(draft).length) next.set(index, draft)
      else next.delete(index)
      return next
    })
    resetResult()
  }

  function resetResult() {
    setResult(undefined)
    setActionError(undefined)
    setFeedback(undefined)
  }

  return (
    <>
      <Button size="small" aria-label="素材 Key" icon={<KeyOutlined />} onClick={() => setOpen(true)}>
        素材 Key
      </Button>
      <Modal
        title="素材 Key"
        open={open}
        width={860}
        closable={!action}
        keyboard={!action}
        maskClosable={!action}
        onCancel={closePanel}
        modalRender={node => (
          <div onDragEnter={handleDragEnter} onDragLeave={handleDragLeave} onDragOver={handleDragOver} onDrop={handleDrop}>
            {node}
          </div>
        )}
        footer={[
          <Button key="close" disabled={!!action} onClick={closePanel}>关闭</Button>,
          <Button key="preview" aria-label="预览修改版" icon={<PlayCircleOutlined />} disabled={disabled} loading={action === 'preview'} onClick={() => void process('preview')}>
            预览修改版
          </Button>,
          <Button key="save" type="primary" aria-label="另存 MP4" icon={<DownloadOutlined />} disabled={disabled} loading={action === 'save'} onClick={() => void process('save')}>
            另存 MP4
          </Button>,
        ]}
      >
        <Space direction="vertical" size="middle" style={{display: 'flex'}}>
          <Typography.Text type="secondary">
            可修改 Key、文字默认颜色（#RRGGBB）和字号（px）。清空颜色或字号可恢复为未设置。素材仅在本地处理，原文件保留。
          </Typography.Text>
          <Space
            wrap
            style={{
              display: 'flex',
              justifyContent: 'center',
              padding: file ? 12 : '22px 12px',
              border: '1px dashed ' + (dragging ? token.colorPrimary : token.colorBorder),
              borderRadius: token.borderRadiusLG,
              background: dragging ? token.colorPrimaryBg : token.colorFillAlter,
            }}
          >
            <Button icon={<UploadOutlined />} disabled={!!action} onClick={() => fileInput.current?.click()}>
              选择本地 MP4
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".mp4,video/mp4"
              aria-label="素材 Key 文件"
              hidden
              onChange={event => {
                acceptFiles(event.currentTarget.files)
                event.currentTarget.value = ''
              }}
            />
            <Typography.Text type={dragging ? undefined : 'secondary'} role="status">
              {dragging ? '松开鼠标，自动检测 Key' : file ? '或拖入另一个 MP4' : '也可以把 MP4 拖到此弹窗'}
            </Typography.Text>
            {file && <Typography.Text style={{overflowWrap: 'anywhere'}}>{file.name}</Typography.Text>}
          </Space>
          {fileError && <Alert type="warning" showIcon message={fileError} />}
          {file && !active && <Spin tip="正在检测 Key 属性…"><div style={{minHeight: 64}} /></Spin>}
          {active && 'error' in active && <Alert type="warning" showIcon message={active.error} />}
          {active && 'details' in active && (details.length ? (
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              scroll={{x: 680}}
              dataSource={details.map((item, id) => ({...item, id}))}
              columns={[
                {title: '原 Key', dataIndex: 'key', render: (key: string) => <Typography.Text code style={{overflowWrap: 'anywhere'}}>{key || '（空）'}</Typography.Text>},
                {title: '类型', dataIndex: 'type', render: (type: string | null) => isTextEffect(type) ? '文字' : type === 'img' || type === 'image' ? '图片' : type ?? '未设置'},
                {title: '默认颜色', width: 126, render: (_, {id, key, type, color}) => isTextEffect(type) ? (
                  <Input
                    aria-label={'默认颜色：' + key}
                    size="small"
                    placeholder="未设置"
                    allowClear
                    value={styles.get(id)?.color ?? color ?? ''}
                    disabled={!!action}
                    onChange={event => editStyle(id, 'color', event.target.value, color ?? '')}
                  />
                ) : <Typography.Text type="secondary">—</Typography.Text>},
                {title: '默认字号', width: 110, render: (_, {id, key, type, fontSize}) => isTextEffect(type) ? (
                  <Input
                    aria-label={'默认字号：' + key}
                    size="small"
                    inputMode="numeric"
                    placeholder="未设置"
                    allowClear
                    value={styles.get(id)?.fontSize ?? String(fontSize ?? '')}
                    disabled={!!action}
                    onChange={event => editStyle(id, 'fontSize', event.target.value, String(fontSize ?? ''))}
                  />
                ) : <Typography.Text type="secondary">—</Typography.Text>},
                {title: '新 Key', width: 180, render: (_, {key}) => (
                  <Input
                    aria-label={'新 Key：' + key}
                    size="small"
                    value={changes.get(key) ?? key}
                    disabled={!!action}
                    onChange={event => editKey(key, event.target.value)}
                  />
                )},
              ]}
            />
          ) : <Alert type="info" showIcon message="这个素材没有动态 Key。" />)}
          {(validationError || actionError) && <Alert type="error" showIcon message={validationError || actionError} />}
          {result?.relocated && <Alert type="warning" showIcon message="修改版可能需要完整下载后才能开始播放。" />}
          {feedback && <Alert type="success" showIcon message={feedback} />}
        </Space>
      </Modal>
    </>
  )
}
