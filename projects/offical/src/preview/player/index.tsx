import {Alert} from 'antd'
import {useEffect, useRef, useState} from 'react'
import UploadVideo from 'src/preview/player/UploadVideo'
import {type YYEvaOptionsType, type YYEvaType, yyEva} from 'yyeva'
import {
  useBackgroundGrid,
  useEffectStore,
  usePlayerInfoStore,
  useVideoFormStore,
  useVideoStore,
} from '../store/usePlayerStore'
export const GiftPlayer = ({backgroundColor}: any) => {
  const setPlayerInfoStore = usePlayerInfoStore(state => state.setPlayerInfoStore)
  //
  const {video} = useVideoStore(state => state)
  const {setVideoFormItem} = useVideoFormStore(state => state)
  const div = useRef<HTMLDivElement>(null)
  const {setEffect} = useEffectStore(state => state)
  const {showGrid} = useBackgroundGrid()
  const [playbackError, setPlaybackError] = useState(false)

  useEffect(() => {
    const container = div.current
    if (!container) return
    let active = true
    let player: YYEvaType | undefined
    const reportError = () => {
      if (active) setPlaybackError(true)
    }
    const start = async () => {
      try {
        const next = await yyEva({
          ...video,
          container,
          onEnd: (error: unknown) => {
            if (error) reportError()
            else if (active) void start()
          },
          onError: reportError,
          onStart: () => {
            if (active) setPlaybackError(false)
          },
          onGetConfig: (options: YYEvaOptionsType) => {
            if (active) setPlayerInfoStore(options)
          },
        })
        if (!active) {
          next.destroy()
          return
        }
        player = next
        setEffect(next.renderer?.videoEntity?.config?.effect)
        setVideoFormItem({videoUrl: video.videoUrl, ...video.effects})
        player.start()
      } catch (error) {
        console.error('YYEVA preview failed', error)
        reportError()
      }
    }
    setPlaybackError(false)
    void start()
    return () => {
      active = false
      player?.destroy()
    }
  }, [video, setEffect, setPlayerInfoStore, setVideoFormItem])

  return (
    <UploadVideo>
      <div
        className={`playbox ${video.mode} ${showGrid ? '' : 'withoutgrid'}`}
        style={{backgroundColor: backgroundColor}}
        ref={div}
      ></div>
      {playbackError && <Alert type="error" showIcon message="无法播放此素材。请检查 MP4 是否能在当前浏览器播放，或切换渲染模式重试。" />}
    </UploadVideo>
  )
}
