import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Linking, Pressable, ScrollView, StyleSheet, Text, TVFocusGuideView, View, useTVEventHandler, useWindowDimensions } from 'react-native'
import Video, { SelectedTrackType, type OnProgressData, type VideoRef } from 'react-native-video'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { absolute, api, ApiError, authHeaders, cached, current, request, trackWrite } from '../api'
import { downloaded, nextDownloaded, offlineProgressSent, readSaved, saveOfflineProgress } from '../downloads'
import { refreshAudioSupport, surroundPlayable } from '../audioSupport'
import { hdrShown, matchFrameRate, refreshVideoSupport, resetFrameRate, videoPlayable } from '../videoSupport'
import { hueArea, hueSyncOn, hueType, matchFrameRateOn, PICTURE_SIZES, pictureSize, pictureSizeNames, setHueSync, setHueType, setPictureSize, stillWatchingAfter, type PictureSize } from '../devicePrefs'
import { Button, Focusable, useFocusOnce } from '../components'
import { LocalSync, loadHub, type Hub } from '../hue'
import { fetchHueMode, hueModeNames, type HueMode } from '../lights'
import { backInterceptor, holdOnReturn, useNav, useScreen } from '../nav'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLock } from '../lock'
import { pauseMusic } from '../music'
import { useLandscape } from '../screen'
import { roomPosition, TogetherPanel, useTogether } from '../together'
import { setSleep, SLEEP_MINUTES, sleepAtEpisodeEnd, sleepDue, sleepLabel, useSleepTimer } from '../sleepTimer'
import { px, scaled, colors, font, gutter, isPhone, quietPress } from '../theme'
import { cueAt, IMAGE_SUBS, parseVtt, pickTracks, streamLabel, TEXT_SUBS, type Cue, type MediaStream, type Prefs } from '../tracks'
import type { Item, ItemDetail, Marker, MediaFile, SkipMode, SkipPrefs } from '../types'
import { chapterAt, chapterName, useChapters } from '../chapters'
import { delayLabel, ScrubThumb, SubtitleSearch, THUMB_WIDTH, useTrickplay } from '../subtitleTools'

const REPORT_EVERY = 10 // seconds
const STALL_MS = 8000 // direct play with no progress this long falls back to the transcoder
const FIRST_FRAME_MS = 20000 // the same before the first frame: a big remux over Wi-Fi can be slow to start
const RECONNECT_MS = 120000 // how long to wait for a restarting server before giving up
const SEEK_SETTLE_MS = 600 // while converting, seeks wait for the presses to stop
const LADDER = [2160, 1080, 720, 480]
const DISCOVER_RESOLVE_MS = 100000 // longer than the server's own 90s limit on finding a Discover video

// What ExoPlayer plays everywhere without extra decoders. Containers are the
// file extension; the rest are ffprobe codec names.
// No answer at all, or the proxy in front saying the server is down.
function serverGone(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504)
}

const DIRECT_CONTAINERS = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'ts', 'm2ts', 'mts'])
const DIRECT_VIDEO = new Set(['h264', 'hevc', 'vp9', 'av1'])
// Audio Android decodes in software on every device.
const DIRECT_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac'])
// Dolby and DTS play only with a decoder on the device or passthrough to the
// TV/receiver. Without either ExoPlayer plays the video silently, so ask first.
const SURROUND_AUDIO = new Set(['ac3', 'eac3', 'dts', 'truehd'])

/** The audio formats to ask the server for when converting. */
function surroundCaps(): { audioCodecs: string[]; surroundCodec?: string } {
  const dolby = ['ac3', 'eac3'].filter(surroundPlayable)
  return { audioCodecs: ['aac', ...dolby], surroundCodec: dolby[0] }
}

const AUDIO_DELAY_STEP = 100 // ms
const AUDIO_DELAY_MAX = 5000 // the server's limit

function audioDelayLabel(ms: number): string {
  if (ms === 0) return 'in sync'
  return `${(Math.abs(ms) / 1000).toFixed(1)}s ${ms > 0 ? 'later' : 'earlier'}`
}

const videoStream = (f: MediaFile) => (f.streams ?? []).find((s) => s.type === 'video')

/** Whether the server should tone map this file's HDR for a screen that doesn't show it. */
function needsTonemap(f: MediaFile): boolean {
  return f.hdr && !hdrShown(videoStream(f)?.range)
}

/** Whether this device can play the file as is with the chosen audio track. */
export function canDirectPlay(f: MediaFile, audioIndex: number): boolean {
  if (!DIRECT_CONTAINERS.has(f.container) || (f.videoCodec && !DIRECT_VIDEO.has(f.videoCodec))) return false
  // The box's own decoders and screen (an older app build, or a box that
  // won't say, counts as able).
  if (!videoPlayable({ codec: f.videoCodec, height: f.height, bitDepth: f.bitDepth, hdr: f.hdr, range: videoStream(f)?.range })) return false
  const audios = (f.streams ?? []).filter((s) => s.type === 'audio')
  const a = audios.find((s) => s.index === audioIndex) ?? audios.find((s) => s.default) ?? audios[0]
  const codec = a?.codec ?? f.audioCodec
  if (!codec) return true // no audio at all
  return DIRECT_AUDIO.has(codec) || (SURROUND_AUDIO.has(codec) && surroundPlayable(codec))
}

function resolutionLabel(h: number): string {
  return h >= 2160 ? '4K' : `${h}p`
}
export const NO_LIVE_BADGE = { hideLiveBadge: true }

// Options → Picture size. Original shows the whole picture with black bars;
// Fill screen crops the edges to fill it; Wide stretches the picture to the
// screen's shape; 4:3 squeezes it into a 4:3 box in the middle, for old shows
// that were stretched wide in the file.
const PICTURE_RESIZE = { fit: 'contain', fill: 'cover', stretch: 'stretch', classic: 'stretch' } as const

function pictureStyle(p: PictureSize, w: number, h: number) {
  if (p !== 'classic' || !w || !h) return StyleSheet.absoluteFill
  const bw = Math.min(w, (h * 4) / 3)
  const bh = Math.min(h, (w * 3) / 4)
  return { position: 'absolute' as const, width: bw, height: bh, left: (w - bw) / 2, top: (h - bh) / 2 }
}

function clock(t: number) {
  t = Math.max(0, Math.floor(t))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

// The subtitles picked in the player for a file, kept on this device so
// reopening the title keeps them (Off included) instead of going back to
// what the profile's subtitle setting would pick.
const subChoiceKey = (fileId: number) => `bb.subs.${fileId}`

async function savedSubChoice(fileId: number): Promise<'off' | number | null> {
  const v = await AsyncStorage.getItem(subChoiceKey(fileId)).catch(() => null)
  if (v === 'off') return 'off'
  const n = v === null ? NaN : Number(v)
  return Number.isInteger(n) ? n : null
}

function sessionId() {
  return `tv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

// What the player needs before it can start: the title, the profile's
// track preferences and the TV's audio formats. Started as soon as Play is
// pressed, alongside the pre-roll check, instead of one after the other.
type PlaybackInfo = [ItemDetail, Prefs | null, Set<string>, unknown]
const prefetched = new Map<number, { at: number; p: Promise<PlaybackInfo> }>()

function loadPlaybackInfo(id: number): Promise<PlaybackInfo> {
  return Promise.all([api.get<ItemDetail>(`/api/items/${id}`), api.get<Prefs>('/api/me/prefs').catch(() => null), refreshAudioSupport(), refreshVideoSupport()])
}

/** Starts loading what the player for id needs; the player picks it up if it's fresh. */
export function prefetchPlayback(id: number) {
  const p = loadPlaybackInfo(id)
  p.catch(() => undefined)
  prefetched.set(id, { at: Date.now(), p })
}

function playbackInfo(id: number): Promise<PlaybackInfo> {
  const hit = prefetched.get(id)
  prefetched.delete(id)
  // Trailers can run for minutes; older answers are loaded again.
  return hit && Date.now() - hit.at < 30_000 ? hit.p : loadPlaybackInfo(id)
}

// ExoPlayer waits for 2.5 s of video before starting and 5 s after a stall.
// One second starts sooner on a LAN, where the next seconds arrive quickly.
const PLAYER_BUFFER = { bufferForPlaybackMs: 1000, bufferForPlaybackAfterRebufferMs: 3000 }

// "Are you still watching?": after stillWatchingAfter() episodes in a row
// that started by themselves with no key pressed (3 unless changed in
// Settings, 0 for never), the next one waits to be asked for, so a TV left
// on doesn't stream (and the server convert) all night.
let autoEpisodes = 0
/** Whether one more episode starting by itself should ask first. */
const stillWatchingDue = (played: number) => {
  const after = stillWatchingAfter()
  return after > 0 && played >= after
}

interface PreRollStep {
  url: string
  label: string
}

/**
 * Plays what the viewer turned on before a movie that starts from the
 * beginning: trailer files of other movies, then the server's intro video.
 * (Other titles' YouTube trailers only play in the web player.)
 */
export default function Player({ id, start = 0, together, offline }: { id: number; start?: number; together?: string; offline?: boolean }) {
  // Watching together skips the trailers and intro, to stay with the others;
  // a download plays at once (they'd need the server).
  const [steps, setSteps] = useState<PreRollStep[] | undefined>(start > 0 || together || offline ? [] : undefined)
  // During the first render, so it's under way before the player below mounts.
  useState(() => !offline && prefetchPlayback(id))
  useEffect(() => {
    if (start > 0 || together || offline) return
    let stale = false
    api
      .get<{ trailers?: { url?: string; title: string }[]; intro?: { url: string } }>(`/api/items/${id}/preroll`)
      .then((p) => {
        if (stale) return
        const out: PreRollStep[] = []
        for (const t of p.trailers ?? []) if (t.url) out.push({ url: t.url, label: `Trailer · ${t.title}` })
        if (p.intro) out.push({ url: p.intro.url, label: '' })
        setSteps(out)
      })
      .catch(() => !stale && setSteps([]))
    return () => {
      stale = true
    }
  }, [id, start, together, offline])
  const next = useCallback(() => setSteps((s) => s?.slice(1)), [])
  const skipAll = useCallback(() => setSteps([]), [])
  if (steps === undefined) {
    return (
      <View style={st.screen}>
        <ActivityIndicator style={st.spinner} color={colors.accent} size="large" />
      </View>
    )
  }
  if (steps.length) {
    const s = steps[0]
    return <IntroVideo key={s.url} uri={absolute(s.url)} label={s.label} onDone={next} onSkipAll={steps.length > 1 ? skipAll : undefined} />
  }
  return <MediaPlayer id={id} start={start} together={offline ? undefined : together} offline={offline} />
}

/** A movie's own trailer file, from its details page. Back or the end returns. */
export function TrailerScreen({ url, title }: { url: string; title: string }) {
  const nav = useNav()
  return <IntroVideo uri={absolute(url)} label={`Trailer · ${title}`} onDone={nav.back} doneLabel="Close" />
}

/**
 * A Discover video or a title's YouTube trailer, played here rather than in
 * the YouTube app: the server finds its stream with yt-dlp and passes it on.
 * When it can't, the YouTube app is offered instead. Back or the end returns.
 */
export function YouTubeScreen({ id, title }: { id: string; title: string }) {
  const nav = useNav()
  const [src, setSrc] = useState<{ url: string; type: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    // yt-dlp can take a while to find the stream (it solves YouTube's
    // JavaScript challenge first), so this waits longer than other requests:
    // the server gives up on its own after 90 seconds and says why.
    let live = true
    request<{ url: string; type: string }>('GET', `/api/discover/videos/${id}`, undefined, undefined, DISCOVER_RESOLVE_MS).then(
      (r) => live && setSrc(r),
      (e) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [id])
  const openYouTube = () =>
    Linking.openURL(`https://www.youtube.com/watch?v=${id}`).then(nav.back, () => setError("Couldn't open YouTube on this device."))

  if (error) {
    return (
      <View style={[st.screen, st.ytError]}>
        <Text style={st.ytErrorTitle}>{title}</Text>
        <Text style={st.ytErrorText}>{error}</Text>
        <View style={st.ytErrorButtons}>
          <Button label="Open in YouTube" primary preferFocus onPress={openYouTube} />
          <Button label="Close" onPress={nav.back} />
        </View>
      </View>
    )
  }
  if (!src) {
    return (
      <View style={st.screen}>
        <ActivityIndicator style={st.spinner} color={colors.accent} size="large" />
        <Text style={st.ytFinding}>Finding the video…</Text>
      </View>
    )
  }
  return (
    <IntroVideo
      uri={absolute(src.url)}
      type={src.type}
      label={title}
      onDone={nav.back}
      onError={() => setError("This video wouldn't play here.")}
      doneLabel="Close"
    />
  )
}

function IntroVideo({
  uri,
  type,
  label,
  onDone,
  onError,
  onSkipAll,
  doneLabel,
}: {
  uri: string
  type?: string
  label?: string
  onDone: () => void
  onError?: () => void
  onSkipAll?: () => void
  doneLabel?: string
}) {
  useLandscape()
  const { active } = useScreen()
  return (
    <View style={st.screen}>
      <Video
        source={{ uri, type, headers: authHeaders() }}
        style={StyleSheet.absoluteFill}
        resizeMode="contain"
        paused={!active}
        selectedTextTrack={{ type: SelectedTrackType.DISABLED }}
        onEnd={onDone}
        onError={onError ?? onDone}
      />
      {!!label && <Text style={st.introLabel}>{label}</Text>}
      <View style={st.introSkip}>
        {onSkipAll && <Button label="Skip all" small onPress={onSkipAll} />}
        <Button label={doneLabel ?? (onSkipAll ? 'Skip' : 'Start movie')} small onPress={onDone} preferFocus />
      </View>
    </View>
  )
}

/**
 * Plays a movie or episode. Direct play first (Android TV decodes most files
 * itself); if the device can't, the server converts it to HLS.
 */
function MediaPlayer({ id, start = 0, together, offline }: { id: number; start?: number; together?: string; offline?: boolean }) {
  const nav = useNav()
  useLandscape()
  // Hidden under another screen (it shouldn't be, but an invite or a deep
  // link could push one): stay paused and leave the remote alone.
  const { active } = useScreen()
  // Music stops for a video.
  useEffect(() => {
    if (active) pauseMusic()
  }, [active])
  const insets = useSafeAreaInsets()
  const lock = useLock()
  const video = useRef<VideoRef>(null)
  const [item, setItem] = useState<Item | null>(null)
  const [file, setFile] = useState<MediaFile | null>(null)
  const [src, setSrc] = useState<{ uri: string; type?: string; startPosition?: number } | null>(null)
  const [mode, setMode] = useState<'direct' | 'transcode'>('direct')
  const [paused, setPaused] = useState(false)
  const [buffering, setBuffering] = useState(true)
  const [pos, setPos] = useState(start)
  const [error, setError] = useState('')
  const [controls, setControls] = useState<'hidden' | 'seek' | 'full'>('hidden')
  const [audio, setAudio] = useState(-1) // stream index; -1 = the file's default
  const [sub, setSub] = useState<MediaStream | undefined>()
  const [cues, setCues] = useState<Cue[]>([])
  const [menu, setMenu] = useState(false)
  const [picture, setPicture] = useState<PictureSize>(pictureSize)
  const win = useWindowDimensions()
  const [subSearch, setSubSearch] = useState(false)
  const [subDelay, setSubDelay] = useState(0) // seconds; positive shows subtitles later
  // Milliseconds the server moves the sound against the picture (positive:
  // later). Anything but 0 means converting, since direct play can't shift it.
  const [audioDelay, setAudioDelay] = useState(0)
  const audioDelayRef = useRef(0)
  const audioDelayTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // The Audio timing button to hand focus back to (for about a second) when
  // the stream restarts under the open menu, or when Reset disappears.
  const [timingFocus, setTimingFocus] = useState<'earlier' | 'later' | null>(null)
  const timingPressed = useRef<'earlier' | 'later' | null>(null)
  const timingFocusTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    if (!menu) timingPressed.current = null
  }, [menu])
  const focusTiming = (which: 'earlier' | 'later') => {
    setTimingFocus(which)
    if (timingFocusTimer.current) clearTimeout(timingFocusTimer.current)
    timingFocusTimer.current = setTimeout(() => setTimingFocus(null), 1000)
  }
  const [subLang, setSubLang] = useState<string | undefined>()
  // -1: play the file as is when this device can; 0: have the server convert
  // it at its own size; otherwise the converted height.
  const [quality, setQuality] = useState(-1)
  const qualityRef = useRef(-1)
  const [notice, setNotice] = useState('')
  const [markers, setMarkers] = useState<Marker[]>([])
  const [skipPrefs, setSkipPrefs] = useState<SkipPrefs>({})
  const say = (text: string) => {
    setNotice(text)
    setTimeout(() => setNotice((n) => (n === text ? '' : n)), 5000)
  }

  const audioRef = useRef(-1) // what the transcoder is told
  const burnRef = useRef(-1) // image subtitle stream burned in by the server
  const offset = useRef(0) // transcodes start at `offset` seconds into the file
  const transcodeId = useRef('')
  const playSession = useRef(sessionId())
  const played = useRef(0)
  const lastTime = useRef(0)
  const lastReport = useRef(0)
  const lastReportAt = useRef(0) // wall clock of the last report, in ms
  const posRef = useRef(start)
  const hideTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const finished = useRef(false)

  const duration = file?.duration || (item?.runtime ? item.runtime * 60 : 0)

  // Load the item, its file and the viewer's track preferences, then start.
  useEffect(() => {
    if (offline) {
      // A download: everything comes from the phone; no server needed.
      const dl = downloaded(id)
      if (!dl?.path || !dl.file) {
        setError('This download is no longer on this phone.')
        return
      }
      // Only the subtitles saved with it (text, as WebVTT) can be shown.
      const streams: MediaStream[] = [
        ...(dl.file.streams ?? []).filter((x) => x.type !== 'subtitle'),
        ...dl.subs.map((x) => ({ index: x.index, type: 'subtitle' as const, codec: 'webvtt', language: x.language, title: x.title, forced: x.forced, hearingImpaired: x.hearingImpaired })),
      ]
      const f: MediaFile = { ...dl.file, streams }
      const picked = pickTracks(streams, cached<Prefs>('/api/me/prefs') ?? null)
      savedSubChoice(f.id).then((saved) => {
        if (saved === 'off') picked.sub = undefined
        else if (saved !== null) picked.sub = streams.find((x) => x.type === 'subtitle' && x.index === saved) ?? picked.sub
        setItem(dl.item)
        setFile(f)
        // A converted copy has the one audio track it was made with.
        const a = dl.height ? -1 : picked.audio
        setAudio(a)
        audioRef.current = a
        if (picked.sub) setSub(picked.sub)
        setSrc({ uri: 'file://' + dl.path, startPosition: posRef.current * 1000 })
      })
      return
    }
    playbackInfo(id).then(
      async ([d, prefs]) => {
        setItem(d.item)
        setMarkers(d.markers ?? [])
        setSkipPrefs((prefs ?? {}) as SkipPrefs)
        const f = d.files?.[0]
        if (!f) {
          setError('This item has no playable file.')
          return
        }
        // The TV's refresh rate to the video's frame rate, before it starts
        // (the screen blanks while it switches).
        if (matchFrameRateOn()) await matchFrameRate(videoStream(f)?.frameRate)
        const picked = pickTracks(f.streams ?? [], prefs)
        // What was picked in the player last time wins over the profile's setting.
        const saved = await savedSubChoice(f.id)
        if (saved === 'off') picked.sub = undefined
        else if (saved !== null) picked.sub = (f.streams ?? []).find((x) => x.type === 'subtitle' && x.index === saved) ?? picked.sub
        setFile(f)
        setSubLang(prefs?.subtitleLanguage)
        setAudio(picked.audio)
        audioRef.current = picked.audio
        if (picked.sub && IMAGE_SUBS.has(picked.sub.codec)) {
          // Image subtitles need the server to burn them in.
          burnRef.current = picked.sub.index
          setSub(picked.sub)
          startTranscode.current = true
        } else if (!canDirectPlay(f, picked.audio)) {
          // A container, codec or audio format this device can't play: convert from the start.
          if (picked.sub) setSub(picked.sub)
          startTranscode.current = true
        } else {
          if (picked.sub) setSub(picked.sub)
          // posRef, not start: a watch party's first update may already have moved it.
          setSrc({ uri: absolute(`/api/files/${f.id}/direct`), startPosition: posRef.current * 1000 })
        }
      },
      (e) => setError(e.message),
    )
  }, [id, start, offline])

  // Text subtitles are drawn by the app from the server's WebVTT, so they
  // stay in sync in both direct play and conversion (cue times are file time).
  useEffect(() => {
    setCues([])
    if (!file || !sub || !TEXT_SUBS.has(sub.codec)) return
    let stale = false
    if (offline) {
      const saved = downloaded(id)?.subs.find((x) => x.index === sub.index)
      if (saved) readSaved(saved.path).then((t) => !stale && setCues(parseVtt(t)))
      return () => {
        stale = true
      }
    }
    fetch(absolute(`/api/files/${file.id}/subtitles/${sub.index}.vtt`), { headers: authHeaders() })
      .then((r) => (r.ok ? r.text() : ''))
      .then((t) => !stale && setCues(parseVtt(t)))
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [file, sub, offline, id])

  // The refresh rate goes back to the TV's own choice after the player.
  useEffect(() => () => resetFrameRate(), [])

  // A Hue hub this device paired for the profile (Settings): the TV drives it itself.
  const localHub = useRef<Hub | null>(null)
  const [hub, setHub] = useState<Hub | null>(null)
  useEffect(() => {
    loadHub().then((h) => {
      localHub.current = h
      setHub(h)
    })
  }, [])

  const report = useCallback(
    (stopped = false, done = false) => {
      if (!item || !file) return
      lastReportAt.current = Date.now()
      // A download keeps its position on the phone too, sent later if the server can't be reached now.
      if (offline) saveOfflineProgress(item.id, done ? duration : posRef.current, duration, done)
      const sent = api
        .post('/api/progress', {
          playSessionId: playSession.current,
          itemId: item.id,
          fileId: file.id,
          position: done ? duration : posRef.current,
          duration,
          paused,
          stopped,
          mode,
          transcodeId: transcodeId.current,
          client: isPhone ? 'Android' : 'Android TV',
          lights: hueSyncOn() && !localHub.current, // this device's own hub: the server's lights stay out of it
          lightsArea: hueArea(),
          lightsMode: hueType(),
          played: Math.round(played.current),
        })
        .then(() => offline && offlineProgressSent(item.id))
        .catch((e) => {
          // Screen time ran out (or it's bedtime): the server says so in words.
          if (e instanceof ApiError && e.status === 403 && /^Screen time/.test(e.message)) {
            setPaused(true)
            setError(e.message)
          }
        })
      if (stopped) trackWrite(sent)
    },
    [item, file, duration, paused, mode, offline],
  )

  // Pausing and resuming are reported at once, for plugins that follow the player (Hue).
  const pauseSeen = useRef(false)
  useEffect(() => {
    if (pauseSeen.current) report()
    pauseSeen.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused])

  // A paused movie stays put when the app comes back, even after the TV's
  // screensaver sent it to the background for a while (App.tsx).
  useEffect(() => {
    if (!active) return
    holdOnReturn.current = paused
    return () => {
      holdOnReturn.current = false
    }
  }, [paused, active])

  // Report a final position and free the transcoder when leaving.
  const reportRef = useRef(report)
  reportRef.current = report
  useEffect(
    () => () => {
      transcodeReq.current++ // a conversion still on its way is freed when it answers
      if (seekTimer.current) clearTimeout(seekTimer.current)
      reportRef.current(true, finished.current)
      if (transcodeId.current) api.del(`/api/transcode/${transcodeId.current}`).catch(() => undefined)
    },
    [],
  )

  // Each conversion request gets a number; an answer to one a newer request
  // replaced is dropped (and its session freed), so quick seeks can't leave
  // the player on an older start point or an ffmpeg running.
  const transcodeReq = useRef(0)
  const answeredReq = useRef(0) // the newest request that has answered (or been given up)
  const seekTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const transcode = useCallback(
    async (at: number) => {
      if (!file) return
      if (offline) {
        setBuffering(false)
        setError("This phone can't play this download. Remove it and download it again at a converted quality.")
        return
      }
      if (seekTimer.current) clearTimeout(seekTimer.current)
      seekTimer.current = undefined
      const req = ++transcodeReq.current
      setBuffering(true)
      setError('')
      try {
        const res = await api.post<{ session: { id: string }; playlist: string }>(`/api/files/${file.id}/transcode`, {
          start: at,
          maxHeight: Math.max(qualityRef.current, 0),
          audioStream: audioRef.current,
          burnSubtitle: burnRef.current,
          replace: transcodeId.current,
          // At the file's own size ExoPlayer switches qualities itself when
          // the server offers several; a picked quality stays fixed.
          adaptive: qualityRef.current <= 0,
          // Picked "Convert", or direct play stuttered: encode H.264 too
          // instead of copying it, so a slow device gets something lighter.
          encodeVideo: qualityRef.current >= 0,
          // Android's AAC decoder handles 5.1 everywhere (and mixes down for
          // stereo TVs), so surround tracks stay surround. AC-3/E-AC-3 the
          // box can decode or pass through to a receiver is copied as is,
          // and DTS/TrueHD becomes Dolby Digital for it (a soundbar on HDMI
          // ARC takes Dolby but not 5.1 PCM).
          ...surroundCaps(),
          maxAudioChannels: 6,
          // HDR on a screen that can't show it: tone mapped to SDR, not washed out.
          tonemap: needsTonemap(file),
          audioDelayMs: audioDelayRef.current,
        })
        if (req !== transcodeReq.current) {
          api.del(`/api/transcode/${res.session.id}`).catch(() => undefined)
          return
        }
        answeredReq.current = req
        transcodeId.current = res.session.id
        offset.current = at
        lastTime.current = 0
        setMode('transcode')
        setSrc({ uri: absolute(res.playlist), type: 'm3u8' })
      } catch (e) {
        if (req === transcodeReq.current) {
          answeredReq.current = req
          // The server is restarting or out of reach: wait for it rather than give up.
          if (serverGone(e)) reconnectRef.current('transcode', at)
          else setError((e as Error).message)
        }
      }
    },
    [file, offline],
  )

  // Direct play again from `at`, with a fresh player (the query makes the
  // source new, so a player that lost its connection isn't reused).
  const directLoads = useRef(0)
  const playDirect = useCallback(
    (at: number) => {
      if (!file) return
      if (transcodeId.current) api.del(`/api/transcode/${transcodeId.current}`).catch(() => undefined)
      answeredReq.current = ++transcodeReq.current
      if (seekTimer.current) clearTimeout(seekTimer.current)
      seekTimer.current = undefined
      transcodeId.current = ''
      offset.current = 0
      lastTime.current = 0
      setMode('direct')
      setBuffering(true)
      setSrc({ uri: absolute(`/api/files/${file.id}/direct?n=${++directLoads.current}`), startPosition: at * 1000 })
    },
    [file],
  )

  // A server restart ends every conversion and cuts direct play's connection.
  // While the server doesn't answer, check again with growing gaps for up to
  // two minutes, then carry on from the same spot the way it was playing
  // (as the screensaver case below does for a conversion the server stopped).
  const reconnectTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const reconnectUntil = useRef(0) // 0: not reconnecting
  const reconnect = useCallback(
    (how: 'direct' | 'transcode', at: number, tries = 0) => {
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
      if (!reconnectUntil.current) reconnectUntil.current = Date.now() + RECONNECT_MS
      if (Date.now() > reconnectUntil.current) {
        reconnectUntil.current = 0
        setNotice('')
        setBuffering(false)
        setError("Lost the server. Try again once it's back on.")
        return
      }
      setError('')
      setBuffering(true)
      setNotice('Lost the server. Reconnecting…')
      reconnectTimer.current = setTimeout(() => {
        reconnectTimer.current = undefined
        api.get('/api/health').then(
          () => {
            setNotice('')
            retried.current = false
            if (how === 'direct') playDirect(at)
            else transcode(at)
          },
          () => reconnect(how, at, tries + 1),
        )
      }, Math.min(2000 * 2 ** tries, 15000))
    },
    [playDirect, transcode],
  )
  const reconnectRef = useRef(reconnect)
  reconnectRef.current = reconnect
  useEffect(
    () => () => {
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current)
    },
    [],
  )

  // Burned-in subtitles chosen up front: start converting once the file is known.
  const startTranscode = useRef(false)
  useEffect(() => {
    if (file && startTranscode.current) {
      startTranscode.current = false
      transcode(posRef.current) // where a watch party's first update put it, if one came first
    }
  }, [file, transcode, start])

  const chooseQuality = (q: number) => {
    setQuality(q)
    qualityRef.current = q
    setMenu(false)
    if (q < 0 && file && burnRef.current < 0 && audioDelayRef.current === 0 && canDirectPlay(file, audioRef.current)) {
      playDirect(posRef.current)
    } else {
      transcode(posRef.current)
    }
  }

  // Direct play that keeps stopping to buffer: the device or the network
  // can't keep up with the file, so have the server convert it.
  const stalls = useRef<number[]>([])
  const lastSeek = useRef(0)
  const onStall = () => {
    const now = Date.now()
    // Buffering right after starting or seeking is expected.
    if (offline || mode !== 'direct' || qualityRef.current >= 0 || lastTime.current < 5 || now - lastSeek.current < 4000) return
    stalls.current = [...stalls.current.filter((t) => now - t < 60000), now]
    if (stalls.current.length < 3) return
    stalls.current = []
    setNotice('Playback kept stopping, so the server is converting this video.')
    setTimeout(() => setNotice(''), 6000)
    qualityRef.current = 0
    setQuality(0)
    transcode(posRef.current)
  }

  const chooseAudio = (index: number) => {
    setAudio(index)
    audioRef.current = index
    if (mode === 'transcode') transcode(posRef.current) // the server mixes the new track
    else if (file && !canDirectPlay(file, index)) transcode(posRef.current) // no decoder for that track here
  }

  // Each change restarts the stream from here, so nudges in a row are sent
  // together once they stop.
  const nudgeAudioDelay = (ms: number) => {
    timingPressed.current = ms < 0 ? 'earlier' : ms > 0 ? 'later' : (timingPressed.current ?? 'earlier')
    // Reset takes itself away, and Android drops focus with it: move it next door.
    if (ms === 0) focusTiming(timingPressed.current)
    const next = ms === 0 ? 0 : Math.max(-AUDIO_DELAY_MAX, Math.min(AUDIO_DELAY_MAX, audioDelayRef.current + ms))
    audioDelayRef.current = next
    setAudioDelay(next)
    if (audioDelayTimer.current) clearTimeout(audioDelayTimer.current)
    audioDelayTimer.current = setTimeout(() => {
      audioDelayTimer.current = undefined
      if (!file) return
      // Back in sync: back to direct play when that's what was playing before.
      if (next === 0 && qualityRef.current < 0 && burnRef.current < 0 && canDirectPlay(file, audioRef.current)) playDirect(posRef.current)
      else if (next !== 0 || mode === 'transcode') transcode(posRef.current)
    }, 800)
  }
  useEffect(() => () => {
    if (audioDelayTimer.current) clearTimeout(audioDelayTimer.current)
    if (timingFocusTimer.current) clearTimeout(timingFocusTimer.current)
  }, [])

  const chooseSub = (s?: MediaStream) => {
    setSub(s)
    setSubDelay(0) // another file, another timing
    if (file) AsyncStorage.setItem(subChoiceKey(file.id), s ? String(s.index) : 'off').catch(() => undefined)
    const burn = s && IMAGE_SUBS.has(s.codec) ? s.index : -1
    if (burn !== burnRef.current) {
      burnRef.current = burn
      // Burned-in subtitles turned off: back to direct play when that's what was playing before.
      if (burn < 0 && qualityRef.current < 0 && audioDelayRef.current === 0 && file && canDirectPlay(file, audioRef.current)) chooseQuality(-1)
      else transcode(posRef.current)
    }
  }

  // The server stops a conversion that hasn't been fetched or reported on for
  // 90 s, which happens when the screensaver backgrounds a paused app (Android
  // stops its timers). Its segments are gone, so start a new one from here.
  // Before blaming the file, check the server is there: if it isn't (a
  // restart), wait for it and carry on as before instead.
  const retried = useRef(false)
  const directRetryAt = useRef(-Infinity) // where direct play last started over after an error
  const onError = useCallback(() => {
    if (offline) {
      setError("This download didn't play. Remove it and download it again.")
      return
    }
    const at = posRef.current
    const how = mode
    const wasPlaying = advanced.current
    setBuffering(true)
    api.get('/api/health').then(
      () => {
        if (how === 'direct') {
          // A file that had been playing fine most likely lost its
          // connection (the server came back already): try it as it was once.
          // One that won't play, or fails again soon, gets converted.
          if (wasPlaying && at > directRetryAt.current + 30) {
            directRetryAt.current = at
            playDirect(at)
          } else transcode(at)
        } else if (!retried.current) {
          retried.current = true
          transcode(at)
        } else setError('Playback failed. The server could not convert this file.')
      },
      () => reconnect(how, at),
    )
  }, [mode, transcode, playDirect, reconnect, offline])
  const awayAt = useRef(0)
  const modeRef = useRef(mode)
  modeRef.current = mode
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        if (!awayAt.current) awayAt.current = Date.now()
        return
      }
      if (state !== 'active') return
      const away = awayAt.current ? Date.now() - awayAt.current : 0
      awayAt.current = 0
      // Long enough for the server to have stopped the conversion: restart it
      // now, while still paused, rather than failing once the buffer runs out.
      if (away > 60000 && modeRef.current === 'transcode' && transcodeId.current) transcode(posRef.current)
    })
    return () => listener.remove()
  }, [transcode])

  // Some TV decoders reject a stream frame by frame without ever raising an
  // error (e.g. 4:4:4 HEVC on Amlogic chips): playback just never starts. If
  // direct play makes no progress for a while, let the server convert it.
  const lastAdvance = useRef(Date.now())
  const advanced = useRef(false) // a frame has played from this source
  useEffect(() => {
    lastAdvance.current = Date.now()
  }, [src, paused, active])
  useEffect(() => {
    advanced.current = false
  }, [src])
  // Android stops timers while the app is away, so the first tick back would
  // see a long gap and convert a file that was playing fine.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') lastAdvance.current = Date.now()
    })
    return () => listener.remove()
  }, [])
  useEffect(() => {
    if (mode !== 'direct' || !src || offline) return
    const t = setInterval(() => {
      if (!paused && active && Date.now() - lastAdvance.current > (advanced.current ? STALL_MS : FIRST_FRAME_MS)) {
        clearInterval(t)
        transcode(posRef.current)
      }
    }, 2000)
    return () => clearInterval(t)
  }, [mode, src, paused, active, transcode, offline])

  // Position-based reports stop while paused or buffering, and the server
  // drops a player from Now Playing after 45 s without one.
  useEffect(() => {
    const t = setInterval(() => {
      if (lastReportAt.current && Date.now() - lastReportAt.current >= REPORT_EVERY * 1000) report()
    }, 5000)
    return () => clearInterval(t)
  }, [report])

  const onProgress = (p: OnProgressData) => {
    // A seek waiting for its conversion: the old stream still reports where
    // it is, which mustn't move the target the presses are adding up.
    if (seekTimer.current || transcodeReq.current !== answeredReq.current) return
    const step = p.currentTime - lastTime.current
    if (step > 0) {
      lastAdvance.current = Date.now()
      advanced.current = true
      retried.current = false
      reconnectUntil.current = 0
    }
    lastTime.current = p.currentTime
    if (!paused && step > 0 && step < 2) played.current += step
    posRef.current = offset.current + p.currentTime
    setPos(posRef.current)
    if (posRef.current - lastReport.current >= REPORT_EVERY || lastReport.current > posRef.current) {
      lastReport.current = posRef.current
      report()
    }
  }

  const onEnd = async () => {
    finished.current = true
    report(false, true)
    if (sleepAtEpisodeEnd()) {
      setSleep(0)
      nav.back()
      return
    }
    if (offline && item) {
      const n = nextDownloaded(item)
      if (n) {
        nav.replace({ name: 'player', id: n.itemId, start: 0, offline: true })
        return
      }
      nav.back()
      return
    }
    if (item?.kind === 'episode') {
      const next = await api.get<Item | undefined>(`/api/items/${item.id}/next`).catch(() => undefined)
      if (next?.id) {
        playNext(next.id, true)
        return
      }
    }
    nav.back()
  }

  const seekTo = (t: number) => {
    t = Math.max(0, duration ? Math.min(t, duration - 2) : t)
    posRef.current = t
    setPos(t)
    lastSeek.current = Date.now()
    lastAdvance.current = Date.now() // a seek in a big file can take a while to land
    // A conversion still starting counts as converting: its player isn't up yet.
    const converting = mode === 'transcode' || transcodeReq.current !== answeredReq.current
    if (!converting) {
      video.current?.seek(t)
      return
    }
    // The server converts from the new point, once the presses stop.
    setBuffering(true)
    if (seekTimer.current) clearTimeout(seekTimer.current)
    seekTimer.current = setTimeout(() => {
      seekTimer.current = undefined
      transcode(posRef.current)
    }, SEEK_SETTLE_MS)
  }

  // Watch Together: everyone else's play, pause, seek and next episode
  // arrive here; this viewer's own go out through userPause and userSeek.
  const [roomId, setRoomId] = useState<string | null>(together ?? null)
  const [togetherOpen, setTogetherOpen] = useState(false)
  const [summary, setSummary] = useState(false)
  // The next episode, held back to ask whether anyone is still watching.
  const [stillAsk, setStillAsk] = useState<number | null>(null)
  // Hue Sync's quick switch in Options, for this device: only once this
  // profile turned Hue Sync on (Settings, or Account on the web).
  const [hueMode, setHueMode] = useState<HueMode | null>(null)
  useEffect(() => {
    fetchHueMode().then(setHueMode)
  }, [])
  const hereMode: HueMode = !hueSyncOn() ? 'off' : hueType() || (hueMode === 'theater' ? 'theater' : 'sync')
  const [hueTick, redraw] = useState(0)
  const hueHere = hub && hueMode !== null && hueMode !== 'off' && hereMode !== 'off' ? hereMode : null
  const localSync = useRef<LocalSync | null>(null)
  useEffect(() => {
    if (!hub || !file || !hueHere) return
    const s = new LocalSync(hub, file.id, hueHere, () => posRef.current)
    s.setPaused(pausedRef.current)
    localSync.current = s
    return () => {
      s.stop()
      localSync.current = null
    }
  }, [hub, file, hueHere, hueTick])
  useEffect(() => {
    localSync.current?.setPaused(paused)
  }, [paused, hueHere])
  const pickHue = (m: HueMode) => {
    if (m === 'off') setHueSync(false)
    else {
      setHueSync(true)
      setHueType(m)
    }
    redraw((n) => n + 1)
    report() // so the lights change now, not at the next ping
    say(m === 'off' ? 'Hue Sync off on this TV' : `Hue Sync: ${hueModeNames[m]}`)
  }
  // Scrubbing on the focused progress bar (TV): ◀ / ▶ move a marker, faster
  // the more they're pressed in a row; it seeks once they stop, or on OK.
  const [seekFocused, setSeekFocused] = useState(false)
  const [scrub, setScrub] = useState<number | null>(null)
  const scrubRef = useRef<number | null>(null)
  const scrubPresses = useRef({ n: 0, at: 0 })
  const scrubTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const commitScrub = () => {
    if (scrubTimer.current) clearTimeout(scrubTimer.current)
    const t = scrubRef.current
    scrubRef.current = null
    setScrub(null)
    if (t !== null) userSeek(t)
  }
  const nudgeScrub = (dir: 1 | -1) => {
    const now = Date.now()
    const p = scrubPresses.current
    p.n = now - p.at < 700 ? p.n + 1 : 0
    p.at = now
    const step = p.n < 3 ? 10 : p.n < 8 ? 30 : 60
    const from = scrubRef.current ?? posRef.current
    const t = Math.max(0, Math.min(duration || from + step, from + dir * step))
    scrubRef.current = t
    setScrub(t)
    if (scrubTimer.current) clearTimeout(scrubTimer.current)
    scrubTimer.current = setTimeout(commitScrub, 900)
  }
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const me = current()?.user.id
  const tg = useTogether(roomId, (s, skew) => {
    const want = roomPosition(s, skew)
    if (s.itemId !== id) {
      nav.replace({ name: 'player', id: s.itemId, start: Math.max(1, want), together: roomId ?? undefined })
      return
    }
    if (Math.abs(want - posRef.current) > 2) seekTo(want)
    setPaused(s.paused)
    if (s.by !== me && s.byName) say(`${s.byName} ${s.paused ? 'paused' : 'played'}`)
  })
  useEffect(() => {
    if (!tg.ended) return
    setRoomId(null)
    say('The watch party has ended.')
  }, [tg.ended])
  const userPause = (p: boolean) => {
    setPaused(p)
    tg.send({ paused: p, position: posRef.current })
  }
  const userSeek = (t: number) => {
    seekTo(t)
    tg.send({ paused: pausedRef.current, position: posRef.current })
  }
  const playNext = (nextId: number, auto = false) => {
    if (auto && !roomId && stillWatchingDue(++autoEpisodes)) {
      setPaused(true)
      setControls('hidden')
      setStillAsk(nextId)
      return
    }
    if (!auto) autoEpisodes = 0
    if (offline) {
      nav.replace({ name: 'player', id: nextId, start: 0, offline: true })
      return
    }
    tg.send({ itemId: nextId, paused: false, position: 0 })
    nav.replace({ name: 'player', id: nextId, start: 0, together: roomId ?? undefined })
  }
  const startTogether = async () => {
    const r = await api.post<{ id: string }>('/api/together', { itemId: id, position: posRef.current, paused: pausedRef.current })
    setRoomId(r.id)
  }

  // Controls: hidden; "seek" (just the progress bar, after ◀/▶ while hidden);
  // or "full" (focusable buttons). They hide again unless paused.
  const showControls = (kind: 'seek' | 'full') => {
    setControls((c) => (c === 'full' ? 'full' : kind))
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setControls('hidden'), kind === 'full' ? 6000 : 2500)
  }
  useEffect(() => {
    if (paused && hideTimer.current) clearTimeout(hideTimer.current) // stay up while paused
    if (!paused && controls !== 'hidden') showControls(controls)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused])
  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
  }, [])
  // Pause takes focus as the buttons come up, once: progress redraws the
  // player four times a second, and a lasting preference pulled focus back
  // to Pause before OK could reach Options or the others.
  const pauseFocus = useFocusOnce(controls === 'full' && !menu && !togetherOpen && !summary && stillAsk === null && !subSearch)
  const menuFocus = useFocusOnce(menu) // the same for the Options menu's current choices

  // The next episode, for the Next button.
  const [next, setNext] = useState<Item | null>(null)
  useEffect(() => {
    if (offline) {
      if (item) setNext(nextDownloaded(item)?.item ?? null)
      return
    }
    if (item?.kind === 'episode') api.get<Item | undefined>(`/api/items/${item.id}/next`).then((n) => setNext(n ?? null), () => undefined)
  }, [item, offline])

  // Skip Intro / Recap / Ad / Credits: a button (OK presses it while the
  // controls are down) or done by itself, by the profile's settings, once
  // per stretch so seeking back into one doesn't skip it again.
  const skipped = useRef(new Set<string>())
  const inMarker = markers.find((m) => pos >= m.start && pos < Math.min(m.end, duration || m.end) - 1)
  const skip = (() => {
    if (!inMarker || roomId) return null // a watch party moves together; nobody skips for everyone
    const key = `${inMarker.kind}:${inMarker.start}`
    const skipMode: SkipMode =
      (inMarker.kind === 'intro' ? skipPrefs.skipIntro : inMarker.kind === 'credits' ? skipPrefs.skipCredits : inMarker.kind === 'recap' ? skipPrefs.skipRecap : skipPrefs.skipAds) ??
      'button'
    if (skipMode === 'off') return null
    if (inMarker.kind === 'credits') {
      if (next && !sleepAtEpisodeEnd()) return { key, mode: skipMode, label: 'Next episode', run: (auto?: boolean) => playNext(next.id, auto) }
      if (duration && inMarker.end < duration - 5) return { key, mode: skipMode, label: 'Skip credits', run: () => userSeek(inMarker.end) }
      return null
    }
    const label = inMarker.kind === 'intro' ? 'Skip intro' : inMarker.kind === 'recap' ? 'Skip recap' : 'Skip ad'
    return { key, mode: skipMode, label, run: () => userSeek(inMarker.end) }
  })()
  const doSkip = (auto = false) => {
    if (!skip) return
    skipped.current.add(skip.key)
    skip.run(auto)
  }
  useEffect(() => {
    if (skip?.mode === 'auto' && !skipped.current.has(skip.key)) {
      if (skip.label !== 'Next episode' || !stillWatchingDue(autoEpisodes + 1) || roomId) {
        say(skip.label === 'Next episode' ? 'Playing the next episode' : skip.label.replace('Skip', 'Skipped the'))
      }
      doSkip(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skip?.key])
  // The sleep timer: checked as the position moves, so a paused player never trips it.
  const sleeping = useSleepTimer()
  useEffect(() => {
    if (!paused && active && sleepDue()) {
      setPaused(true)
      say('Sleep timer: paused')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Math.floor(pos / 5)])
  const skipButton = skip?.mode === 'button' && !skipped.current.has(skip.key) && controls !== 'full' && !menu && !summary && stillAsk === null && !subSearch && !togetherOpen


  // Back closes the menu, then the controls, before leaving the player; a locked player swallows it.
  useEffect(() => {
    if (!active) return
    backInterceptor.current = () => {
      if (lock.handleBack()) return true
      if (subSearch) {
        setSubSearch(false)
        return true
      }
      if (togetherOpen) {
        setTogetherOpen(false)
        return true
      }
      if (summary) {
        setSummary(false)
        return true
      }
      if (stillAsk !== null) {
        nav.back()
        return true
      }
      if (menu) {
        setMenu(false)
        return true
      }
      if (controls === 'full') {
        setControls('hidden')
        return true
      }
      return false
    }
    return () => {
      backInterceptor.current = null
    }
  })

  useTVEventHandler((evt) => {
    // Android TV only delivers the key-up half to JS (key-down drives native
    // focus), so act on key up and ignore any key-down that does arrive.
    if (!evt || evt.eventKeyAction === 0 || !active) return
    autoEpisodes = 0 // someone is there
    if (menu || togetherOpen || summary || stillAsk !== null || subSearch) return // the menu's buttons handle the keys
    if (controls === 'full') {
      // The buttons have focus; any key just keeps the controls up.
      if (!paused) showControls('full')
      if (seekFocused && (evt.eventType === 'left' || evt.eventType === 'right')) {
        nudgeScrub(evt.eventType === 'left' ? -1 : 1)
        return
      }
      if (evt.eventType === 'playPause') userPause(!pausedRef.current)
      return
    }
    if (evt.eventType === 'select' && skipButton) {
      doSkip()
      return
    }
    switch (evt.eventType) {
      case 'select':
      case 'up':
      case 'down':
      case 'menu':
      case 'info':
        showControls('full')
        break
      case 'playPause':
        userPause(!pausedRef.current)
        showControls('full')
        break
      case 'play':
        userPause(false)
        break
      case 'pause':
        userPause(true)
        showControls('full')
        break
      case 'left':
      case 'rewind':
        userSeek(posRef.current - 10)
        showControls('seek')
        break
      case 'right':
      case 'fastForward':
        userSeek(posRef.current + 30)
        showControls('seek')
        break
    }
  })

  const audios = (file?.streams ?? []).filter((s) => s.type === 'audio')
  const subs = (file?.streams ?? []).filter((s) => s.type === 'subtitle' && (TEXT_SUBS.has(s.codec) || IMAGE_SUBS.has(s.codec)))
  // ExoPlayer numbers audio tracks in file order, so the direct-play choice is a position.
  const audioPos = audios.findIndex((s) => s.index === audio)
  const cue = sub && TEXT_SUBS.has(sub.codec) ? cueAt(cues, pos - subDelay) : ''
  const nudgeSubDelay = (d: number) => setSubDelay((v) => Math.round((v + d) * 10) / 10)
  const subtitleDownloaded = (streams: MediaStream[], index: number) => {
    setSubSearch(false)
    if (file) setFile({ ...file, streams })
    const s = streams.find((x) => x.index === index)
    if (s) chooseSub(s)
    say('Subtitles added')
  }
  // Scrub previews: above the marker while scrubbing (TV) or dragging (phone).
  const thumbs = useTrickplay(offline ? undefined : file?.id)
  const chapters = useChapters(offline ? undefined : file?.id)
  const chapterIdx = chapterAt(chapters, pos)
  const scrubChapter = scrub !== null && chapters.length ? ` · ${chapterName(chapters, chapterAt(chapters, scrub))}` : ''
  const [dragT, setDragT] = useState<number | null>(null)
  const [barWidth, setBarWidth] = useState(0)
  const previewT = scrub ?? dragT

  const title = item ? (item.kind === 'episode' ? `${item.showTitle} · S${item.seasonNumber}E${item.episodeNumber}` : item.title) : ''
  const subtitleLine = item?.kind === 'episode' ? item.title : ''
  const pct = duration ? Math.min(100, (pos / duration) * 100) : 0
  // A sideways phone has the navigation bar (or a camera cut-out) on one side; keep controls clear of it.
  const barsPad = isPhone ? { paddingLeft: insets.left + px(60), paddingRight: insets.right + px(60), paddingBottom: insets.bottom + px(30) } : null

  return (
    <View style={st.screen}>
      {src && (
        <Video
          // A fresh player per source: after a failed hardware decode the old
          // surface can stay black even though the converted stream plays.
          key={src.uri}
          ref={video}
          // The app's own views hold focus (a full-screen Pressable, or the
          // menu); a focusable video surface took it from the open menu each
          // time the stream restarted, leaving the remote's arrows dead.
          focusable={false}
          // The server's conversion stream is an HLS "event" playlist, which ExoPlayer badges as LIVE.
          controlsStyles={NO_LIVE_BADGE}
          source={{ ...src, headers: authHeaders(), bufferConfig: PLAYER_BUFFER }}
          style={pictureStyle(picture, win.width, win.height)}
          resizeMode={PICTURE_RESIZE[picture]}
          paused={paused || !active}
          // react-native-video turns keep-screen-on back on whenever pausing
          // reports a "ready" state, so the TV's screensaver never came on.
          preventsDisplaySleepDuringVideoPlayback={!paused && active}
          selectedAudioTrack={mode === 'direct' && audioPos >= 0 ? { type: SelectedTrackType.INDEX, value: audioPos } : undefined}
          // The app draws text subtitles itself (cues above) and the server
          // burns in image ones. Left alone, ExoPlayer also shows a file's
          // default or forced track (or follows Android's caption setting),
          // which Subtitles → Off can't turn off.
          selectedTextTrack={{ type: SelectedTrackType.DISABLED }}
          onProgress={onProgress}
          onLoad={(d) => {
            // ExoPlayer quietly drops a video track this device can't decode
            // (10-bit H.264, some HEVC, VC-1 …) and plays only the sound.
            // No picture in direct play: let the server convert the file.
            if (mode === 'direct' && file?.videoCodec && !d.naturalSize?.width) {
              transcode(posRef.current)
              return
            }
            setBuffering(false)
            showControls('seek') // a glimpse of the title and position
            // Restarted for a new audio timing with the menu still open: keep
            // the remote on the button that was being pressed.
            if (menu && timingPressed.current) focusTiming(timingPressed.current)
          }}
          onBuffer={({ isBuffering }) => {
            if (isBuffering && !buffering) lastAdvance.current = Date.now() // each stall gets its own 8 s
            setBuffering(isBuffering)
            if (isBuffering) onStall()
          }}
          onError={onError}
          onEnd={onEnd}
          progressUpdateInterval={250}
        />
      )}
      {/* TV: something must hold focus or Android never hands the remote's keys to the app.
          Phone: tapping the picture shows or hides the controls. */}
      <Pressable android_disableSound={quietPress}
        style={StyleSheet.absoluteFill}
        hasTVPreferredFocus={!menu && !togetherOpen && !summary && stillAsk === null && !subSearch && controls !== 'full'}
        focusable={!menu && !togetherOpen && !summary && stillAsk === null && !subSearch && controls !== 'full'}
        onPress={
          isPhone
            ? () => {
                autoEpisodes = 0
                if (lock.locked) lock.poke()
                else if (controls === 'full') setControls('hidden')
                else showControls('full')
              }
            : undefined
        }
      />
      {!!cue && (
        <View style={[st.cueWrap, (controls !== 'hidden' || paused || menu) && st.cueRaised]} pointerEvents="none">
          <Text style={st.cue}>{cue}</Text>
        </View>
      )}
      {buffering && !error && <ActivityIndicator style={st.spinner} color={colors.accent} size="large" />}
      {skipButton && skip && (
        <Pressable android_disableSound={quietPress} focusable={false} onPress={() => doSkip()} style={st.skipPill}>
          <Text style={st.skipText}>{skip.label}{isPhone ? '' : '   ·   OK'}  ▶▶</Text>
        </Pressable>
      )}
      {!!error && (
        <View style={st.errorBox}>
          <Text style={st.errorText}>{error}</Text>
          <Text style={st.hint}>Press Back to return.</Text>
        </View>
      )}
      {(controls !== 'hidden' || paused) && !error && !menu && !togetherOpen && !summary && stillAsk === null && !subSearch && !lock.locked && (
        <Pressable android_disableSound={quietPress} style={[st.overlay, barsPad]} focusable={false} onPress={isPhone ? () => setControls('hidden') : undefined}>
          <View style={st.topRow}>
            {isPhone && (
              <Pressable android_disableSound={quietPress} onPress={nav.back} hitSlop={24} style={st.backBtn}>
                <Text style={st.backText}>‹</Text>
              </Pressable>
            )}
            <View style={st.flex}>
              <Text style={st.title} numberOfLines={1}>{title}</Text>
              {!!subtitleLine && <Text style={st.sub} numberOfLines={1}>{subtitleLine}</Text>}
            </View>
          </View>
          <View onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}>
            {file && thumbs && previewT !== null && duration > 0 && barWidth > 0 && (
              <View
                pointerEvents="none"
                style={[st.preview, { left: Math.max(0, Math.min(barWidth - THUMB_WIDTH, (previewT / duration) * barWidth - THUMB_WIDTH / 2)) }]}
              >
                <ScrubThumb fileId={file.id} info={thumbs} t={previewT} />
              </View>
            )}
            {isPhone ? (
              <SeekBar pct={pct} duration={duration} chapters={chapters} onDrag={setDragT} onSeek={(t) => {
                userSeek(t)
                showControls('full')
              }} />
            ) : (
              <TVFocusGuideView trapFocusLeft trapFocusRight>
                <Focusable
                  focusable={controls === 'full'}
                  onFocus={() => setSeekFocused(true)}
                  onBlur={() => {
                    setSeekFocused(false)
                    if (scrubRef.current !== null) commitScrub()
                  }}
                  onPress={commitScrub}
                  style={st.seekFocus}
                >
                  <View style={st.track}>
                    <View style={[st.fill, { width: `${pct}%` }]} />
                    <ChapterTicks chapters={chapters} duration={duration} />
                    {scrub !== null && duration > 0 && <View style={[st.scrubMark, { left: `${Math.min(100, (scrub / duration) * 100)}%` }]} />}
                  </View>
                </Focusable>
              </TVFocusGuideView>
            )}
            <View style={st.times}>
              <Text style={st.time}>{clock(scrub ?? pos)}</Text>
              <Text style={st.mode}>
                {scrub !== null
                  ? `Jump to ${clock(scrub)}${scrubChapter}: OK or wait`
                  : seekFocused
                    ? '◀ ▶ to move through the video'
                    : paused
                      ? 'Paused'
                      : offline
                        ? 'Downloaded'
                        : mode === 'direct'
                        ? 'Direct play'
                        : quality > 0
                          ? `Converting · ${resolutionLabel(quality)}`
                          : 'Converting'}
              </Text>
              <Text style={[st.time, st.timeEnd]}>-{clock(duration - pos)}</Text>
            </View>
            {controls === 'full' ? (
              <View style={st.controlRow}>
                <Button small label="⟲ 10s" onPress={() => userSeek(posRef.current - 10)} />
                <Button small primary preferFocus={pauseFocus} label={paused ? '▶  Play' : '❚❚  Pause'} onPress={() => userPause(!pausedRef.current)} />
                <Button small label="30s ⟳" onPress={() => userSeek(posRef.current + 30)} />
                {next && <Button small label="Next episode  ▶▶" onPress={() => playNext(next.id)} />}
                {!!item?.overview && (
                  <Button
                    small
                    label="Summary"
                    onPress={() => {
                      setControls('hidden')
                      setSummary(true)
                    }}
                  />
                )}
                <Button small label={roomId ? `Options · Together (${tg.room?.members.length ?? 1})` : 'Options'} onPress={() => setMenu(true)} />
                {isPhone && !roomId && !offline && (
                  <Button small label="Play on a TV" onPress={() => nav.replace({ name: 'cast', id, start: posRef.current })} />
                )}
                {isPhone && (
                  <Button
                    small
                    label="Lock"
                    onPress={() => {
                      setControls('hidden')
                      lock.startLock()
                    }}
                  />
                )}
              </View>
            ) : (
              <Text style={st.hint}>{isPhone ? 'Tap for controls' : 'OK for controls   ◀ 10s back   ▶ 30s forward'}</Text>
            )}
          </View>
        </Pressable>
      )}
      {!!notice && (
        <View style={st.notice} pointerEvents="none">
          <Text style={st.noticeText}>{notice}</Text>
        </View>
      )}
      {stillAsk !== null && (
        <View style={[st.menu, barsPad]}>
          <Text style={st.summaryTitle}>Are you still watching?</Text>
          <Text style={st.summaryMeta}>{stillWatchingAfter() === 1 ? 'An episode has played without a button being pressed.' : `${stillWatchingAfter()} episodes have played in a row without a button being pressed.`}</Text>
          <View style={st.controlRow}>
            <Button
              small
              preferFocus
              label="Keep watching"
              onPress={() => {
                autoEpisodes = 0
                playNext(stillAsk)
              }}
            />
            <Button small label="Stop" onPress={nav.back} />
          </View>
        </View>
      )}
      {summary && item && (
        <View style={[st.menu, barsPad]}>
          <Text style={st.summaryTitle}>{title}</Text>
          {!!subtitleLine && <Text style={st.sub}>{subtitleLine}</Text>}
          <Text style={st.summaryMeta}>
            {[item.year, item.runtime ? `${item.runtime} min` : '', item.rating ? `★ ${item.rating.toFixed(1)}` : ''].filter(Boolean).join('  ·  ')}
          </Text>
          <ScrollView style={st.summaryScroll}>
            <Text style={st.summaryText}>{item.overview}</Text>
          </ScrollView>
          <View style={st.controlRow}>
            <Button small preferFocus label="Close" onPress={() => setSummary(false)} />
          </View>
        </View>
      )}
      {menu && (
        <View style={[st.menu, barsPad]}>
          {!offline && <Text style={st.menuTitle}>Watch together</Text>}
          {!offline && <ScrollView horizontal contentContainerStyle={st.menuRow}>
            <Button
              small
              primary={!!roomId}
              label={roomId ? `Together (${tg.room?.members.length ?? 1}): invite or leave` : 'Watch together'}
              onPress={() => {
                setMenu(false)
                setControls('hidden')
                setTogetherOpen(true)
              }}
            />
          </ScrollView>}
          {!offline && item && (item.kind === 'movie' || item.kind === 'episode') && (
            <>
              <Text style={st.menuTitle}>Report a problem</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                {([['video', 'Picture'], ['audio', 'Sound'], ['subtitles', 'Subtitles'], ['wrong', 'Wrong file'], ['other', 'Something else']] as const).map(([kind, label]) => (
                  <Button
                    key={kind}
                    small
                    label={label}
                    onPress={() => {
                      setMenu(false)
                      api
                        .post(`/api/items/${item.id}/problems`, { kind, position: Math.floor(posRef.current) })
                        .then(() => say('Thanks, an admin will take a look'), (e: Error) => say(e.message))
                    }}
                  />
                ))}
              </ScrollView>
            </>
          )}
          {hueMode !== null && hueMode !== 'off' && (
            <>
              <Text style={st.menuTitle}>Hue Sync</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                {(['sync', 'theater', 'off'] as HueMode[]).map((m) => (
                  <Button key={m} small primary={hereMode === m} label={hueModeNames[m]} onPress={() => pickHue(m)} />
                ))}
              </ScrollView>
            </>
          )}
          {chapters.length > 0 && (
            <>
              <Text style={st.menuTitle}>Chapters</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                {chapters.map((c, i) => (
                  <Button
                    key={i}
                    small
                    primary={i === chapterIdx}
                    label={`${clock(c.start)}  ${chapterName(chapters, i)}`}
                    onPress={() => {
                      setMenu(false)
                      userSeek(c.start)
                      say(chapterName(chapters, i))
                    }}
                  />
                ))}
              </ScrollView>
            </>
          )}
          {file && !offline && (
            <>
              <Text style={st.menuTitle}>Quality</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                {canDirectPlay(file, audioRef.current) && burnRef.current < 0 && audioDelay === 0 && (
                  <Button small primary={mode === 'direct'} preferFocus={menuFocus && mode === 'direct'} label={`Original · Direct play`} onPress={() => chooseQuality(-1)} />
                )}
                <Button
                  small
                  primary={mode === 'transcode' && quality <= 0}
                  label={`Original${file.height ? ` (${resolutionLabel(file.height)})` : ''} · Convert`}
                  onPress={() => chooseQuality(0)}
                />
                {LADDER.filter((h) => h < file.height).map((h) => (
                  <Button key={h} small primary={mode === 'transcode' && quality === h} label={`${resolutionLabel(h)} · Convert`} onPress={() => chooseQuality(h)} />
                ))}
              </ScrollView>
            </>
          )}
          {audios.length > 1 && (
            <>
              <Text style={st.menuTitle}>Audio</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                {audios.map((a, i) => {
                  const on = audio === a.index || (audio === -1 && (a.default || (i === 0 && !audios.some((x) => x.default))))
                  return <Button key={a.index} small primary={on} label={streamLabel(a)} onPress={() => chooseAudio(a.default || (i === 0 && !audios.some((x) => x.default)) ? -1 : a.index)} />
                })}
              </ScrollView>
            </>
          )}
          {file && !offline && audios.length > 0 && (
            <>
              <Text style={st.menuTitle}>Audio timing · {audioDelayLabel(audioDelay)}</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                <Button small label="Sound earlier  −0.1s" preferFocus={timingFocus === 'earlier'} onPress={() => nudgeAudioDelay(-AUDIO_DELAY_STEP)} />
                <Button small label="Sound later  +0.1s" preferFocus={timingFocus === 'later'} onPress={() => nudgeAudioDelay(AUDIO_DELAY_STEP)} />
                {audioDelay !== 0 && <Button small label="Reset" onPress={() => nudgeAudioDelay(0)} />}
              </ScrollView>
            </>
          )}
          <Text style={st.menuTitle}>Subtitles</Text>
          <ScrollView horizontal contentContainerStyle={st.menuRow}>
            <Button small primary={!sub} preferFocus={menuFocus && !sub} label="Off" onPress={() => chooseSub(undefined)} />
            {subs.map((s) => (
              <Button
                key={s.index}
                small
                primary={sub?.index === s.index}
                preferFocus={menuFocus && sub?.index === s.index}
                label={streamLabel(s) + (IMAGE_SUBS.has(s.codec) ? ' · burned in' : '')}
                onPress={() => chooseSub(s)}
              />
            ))}
          </ScrollView>
          {subs.length === 0 && <Text style={st.hint}>{offline ? 'No subtitles were saved with this download.' : 'This file has no subtitles.'}</Text>}
          {!current()?.user.kid && file && !offline && (
            <ScrollView horizontal contentContainerStyle={st.menuRow}>
              <Button
                small
                label="Find subtitles online"
                onPress={() => {
                  setMenu(false)
                  setControls('hidden')
                  setSubSearch(true)
                }}
              />
            </ScrollView>
          )}
          {!!sub && TEXT_SUBS.has(sub.codec) && (
            <>
              <Text style={st.menuTitle}>Subtitle timing · {delayLabel(subDelay)}</Text>
              <ScrollView horizontal contentContainerStyle={st.menuRow}>
                <Button small label="Earlier  −0.5s" onPress={() => nudgeSubDelay(-0.5)} />
                <Button small label="Later  +0.5s" onPress={() => nudgeSubDelay(0.5)} />
                {subDelay !== 0 && <Button small label="Reset" onPress={() => setSubDelay(0)} />}
              </ScrollView>
            </>
          )}
          <Text style={st.menuTitle}>Picture size</Text>
          <ScrollView horizontal contentContainerStyle={st.menuRow}>
            {PICTURE_SIZES.map((p) => (
              <Button
                key={p}
                small
                primary={picture === p}
                label={pictureSizeNames[p]}
                onPress={() => {
                  setPicture(p)
                  setPictureSize(p)
                }}
              />
            ))}
          </ScrollView>
          <Text style={st.menuTitle}>Sleep timer · {sleepLabel()}</Text>
          <ScrollView horizontal contentContainerStyle={st.menuRow}>
            <Button small primary={!sleeping} label="Off" onPress={() => setSleep(0)} />
            {SLEEP_MINUTES.map((m) => (
              <Button key={m} small label={`${m} min`} onPress={() => { setSleep(m); say(`Pausing in ${m} minutes`) }} />
            ))}
            {item?.kind === 'episode' && (
              <Button small primary={sleepAtEpisodeEnd()} label="End of episode" onPress={() => { setSleep('episode'); say('Stopping after this episode') }} />
            )}
          </ScrollView>
          {isPhone ? <Button small label="Done" onPress={() => setMenu(false)} style={st.done} /> : <Text style={st.hint}>Back closes this menu</Text>}
        </View>
      )}
      {subSearch && file && (
        <SubtitleSearch fileId={file.id} language={subLang} onDone={subtitleDownloaded} style={barsPad} />
      )}
      {togetherOpen && (
        <TogetherPanel
          roomId={roomId}
          room={tg.room}
          onStart={startTogether}
          onLeave={() => {
            setRoomId(null)
            setTogetherOpen(false)
          }}
          onClose={() => setTogetherOpen(false)}
        />
      )}
      {lock.layer}
    </View>
  )
}

/** A thin gap in the progress bar where each chapter after the first starts. */
function ChapterTicks({ chapters, duration }: { chapters: { start: number }[]; duration: number }) {
  if (!duration || chapters.length < 2) return null
  return (
    <>
      {chapters.slice(1).map((c, i) =>
        c.start < duration ? <View key={i} pointerEvents="none" style={[st.chapterTick, { left: `${(c.start / duration) * 100}%` }]} /> : null,
      )}
    </>
  )
}

/** A touch progress bar: drag or tap to pick a time; the video seeks when the finger lifts. */
export function SeekBar({ pct, duration, chapters, onSeek, onDrag }: { pct: number; duration: number; chapters: { start: number }[]; onSeek: (t: number) => void; onDrag: (t: number | null) => void }) {
  const bar = useRef<View>(null)
  const box = useRef({ x: 0, width: 1 }) // the bar's position on screen
  const [drag, setDrag] = useState<number | null>(null) // 0..1 while the finger is down
  // Screen coordinates: locationX would be relative to whatever is under the finger (e.g. the time label).
  const at = (pageX: number) => Math.max(0, Math.min(1, (pageX - box.current.x) / box.current.width))
  const shown = drag !== null ? drag * 100 : pct
  useEffect(() => onDrag(drag !== null ? drag * duration : null), [drag, duration, onDrag])
  return (
    <View
      ref={bar}
      style={st.seekArea}
      onLayout={() => bar.current?.measureInWindow((x, _y, w) => (box.current = { x, width: w || 1 }))}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(e) => setDrag(at(e.nativeEvent.pageX))}
      onResponderMove={(e) => setDrag(at(e.nativeEvent.pageX))}
      onResponderRelease={() => {
        if (drag !== null) onSeek(drag * duration)
        setDrag(null)
      }}
    >
      <View style={st.track} pointerEvents="none">
        <View style={[st.fill, { width: `${shown}%` }]} />
        <ChapterTicks chapters={chapters} duration={duration} />
      </View>
      <View style={[st.thumb, { left: `${shown}%` }]} pointerEvents="none" />
      {drag !== null && <Text style={[st.dragTime, { left: `${shown}%` }]} pointerEvents="none">{clock(drag * duration)}</Text>}
    </View>
  )
}

const st = StyleSheet.create(scaled({
  flex: { flex: 1 },
  introSkip: { position: 'absolute', right: 60, bottom: 40, flexDirection: 'row' },
  skipPill: { position: 'absolute', right: 60, bottom: 90, backgroundColor: 'rgba(20,24,29,0.9)', borderColor: colors.text, borderWidth: 2, borderRadius: 10, paddingHorizontal: 28, paddingVertical: 14 },
  skipText: { color: colors.text, fontSize: font.body, fontWeight: '800' },
  ytError: { justifyContent: 'center', paddingHorizontal: gutter },
  ytErrorTitle: { color: colors.text, fontSize: font.heading, fontWeight: '700' },
  ytErrorText: { color: colors.muted, fontSize: font.body, marginTop: 12, marginBottom: 30, maxWidth: 1300 },
  ytErrorButtons: { flexDirection: 'row', flexWrap: 'wrap' },
  ytFinding: { position: 'absolute', top: '50%', left: 0, right: 0, marginTop: 40, textAlign: 'center', color: colors.muted, fontSize: font.body },
  introLabel: { position: 'absolute', left: 60, bottom: 52, color: colors.text, fontSize: font.small, opacity: 0.85 },
  topRow: { flexDirection: 'row', alignItems: 'center' },
  backBtn: { paddingRight: 24 },
  backText: { color: '#fff', fontSize: 64, fontWeight: '300', lineHeight: 70 },
  seekArea: { height: 60, justifyContent: 'center' },
  thumb: { position: 'absolute', top: 15, width: 30, height: 30, marginLeft: -15, borderRadius: 15, backgroundColor: colors.accent },
  dragTime: { position: 'absolute', top: -50, width: 140, marginLeft: -70, textAlign: 'center', color: '#fff', fontSize: font.body, fontWeight: '700' },
  done: { alignSelf: 'flex-start', marginTop: 16 },
  screen: { flex: 1, backgroundColor: '#000' },
  spinner: { position: 'absolute', top: '50%', left: '50%', marginLeft: -18, marginTop: -18 },
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'space-between', paddingHorizontal: isPhone ? 60 : gutter, paddingVertical: isPhone ? 30 : 60, backgroundColor: 'rgba(0,0,0,0.35)' },
  title: { color: '#fff', fontSize: font.title, fontWeight: '800' },
  sub: { color: '#d6dbe1', fontSize: font.body, marginTop: 6 },
  track: { height: 10, borderRadius: 5, backgroundColor: 'rgba(255,255,255,0.25)' },
  fill: { height: 10, borderRadius: 5, backgroundColor: colors.accent },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
  // A minimum width keeps the times from shifting as the digits change.
  time: { color: '#fff', fontSize: font.body, fontVariant: ['tabular-nums'], minWidth: 150 },
  timeEnd: { textAlign: 'right' },
  mode: { color: colors.accent, fontSize: font.small, fontWeight: '700' },
  notice: { position: 'absolute', top: px(40), left: gutter, right: gutter, alignItems: 'center' },
  noticeText: { color: colors.text, fontSize: font.small, backgroundColor: 'rgba(11,13,16,0.85)', paddingHorizontal: px(20), paddingVertical: px(10), borderRadius: px(8), overflow: 'hidden' },
  hint: { color: '#c3c9d0', fontSize: font.small, marginTop: 10, textAlign: 'center' },
  errorBox: { position: 'absolute', top: '40%', alignSelf: 'center', backgroundColor: 'rgba(20,24,29,0.95)', padding: 40, borderRadius: 20, maxWidth: 1300 },
  errorText: { color: colors.text, fontSize: font.body, textAlign: 'center' },
  cueWrap: { position: 'absolute', left: 160, right: 160, bottom: 90, alignItems: 'center' },
  cueRaised: { bottom: 260 },
  cue: { color: '#fff', fontSize: 46, fontWeight: '600', textAlign: 'center', lineHeight: 60, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 18, borderRadius: 8 },
  menu: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: gutter, paddingTop: 30, paddingBottom: 50, backgroundColor: 'rgba(11,13,16,0.94)' },
  menuTitle: { color: colors.muted, fontSize: font.small, fontWeight: '700', marginTop: 10, marginBottom: 6 },
  menuRow: { paddingVertical: 10 },
  // Phones and tablets wrap onto a second line rather than run off the sides.
  controlRow: { flexDirection: 'row', flexWrap: isPhone ? 'wrap' : 'nowrap', justifyContent: 'center', marginTop: 24 },
  seekFocus: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 6 },
  preview: { position: 'absolute', bottom: '100%', marginBottom: 16 },
  chapterTick: { position: 'absolute', top: 0, width: 4, height: 10, marginLeft: -2, backgroundColor: 'rgba(0,0,0,0.75)' },
  scrubMark: { position: 'absolute', top: -8, width: 6, height: 26, marginLeft: -3, borderRadius: 3, backgroundColor: '#fff' },
  summaryTitle: { color: colors.text, fontSize: font.title, fontWeight: '700' },
  summaryMeta: { color: colors.muted, fontSize: font.small, marginTop: 8 },
  summaryScroll: { maxHeight: 260, marginTop: 14 },
  summaryText: { color: colors.text, fontSize: font.body, lineHeight: 34 },
}))
