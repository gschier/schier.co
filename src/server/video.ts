import { spawn } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { setPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { VIDEOS } from '#/lib/media'
import { db } from '#/server/db'
import { cleanPoster, queued } from '#/server/images'
import { recordImage } from '#/server/media'
import type { Access } from '#/server/oauth'
import { storage, VIDEO_SOURCES } from '#/server/storage'
import { videoTakenAt } from '#/server/takenAt'
import { attachUpload, extension } from '#/server/uploads'

// Videos for posts (BRIEF.md, Responsive images and video). An upload is
// streamed to a file, never held in memory, and kept privately as it came
// under video-sources/{id}{ext}. In the background, one at a time and at
// the lowest priority, ffmpeg makes it an H.264 and AAC MP4 of at most
// 1080p with its moov atom first (so it plays and seeks before it has all
// arrived), no metadata (location above all), and HDR mapped to SDR; and a
// poster frame, cleaned as photos are. They are kept at video/{id}.mp4 and
// video/{id}.jpg. Until then the media table says it is processing, and the
// renderer shows the admin a placeholder and readers nothing.
//
// ffmpeg is the ffmpeg-static package's binary (fetched for the platform by
// its install script), so the server needs nothing installed; FFMPEG_PATH
// overrides it, and failing both, ffmpeg on the PATH.

/// The largest video taken.
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024

const TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' }

/// Whether a file of [type] named [name] is a video the site takes: MP4,
/// MOV or WebM, by its type or, when the type says nothing, its extension.
export function isVideoUpload(type: string, name: string): boolean {
  const t = type.trim().toLowerCase()
  if (['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v'].includes(t)) return true
  return (t === '' || t === 'application/octet-stream') && !!TYPES[extension(name).toLowerCase()]
}

export class VideoRefusal extends Error {}

/// The ffmpeg to run.
export function ffmpegPath(): string {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  // From the app's own node_modules: found from this code (in the repo, or
  // in the build under .output/), or else from where the server was started.
  for (const from of [import.meta.url, join(process.cwd(), 'package.json')]) {
    try {
      const path = createRequire(from)('ffmpeg-static') as string | null
      if (path && existsSync(path)) return path
    } catch {}
  }
  return 'ffmpeg'
}

// ---------------------------------------------------------------------------
// Uploading

/// Streams [body] into a new scratch folder's `upload` file, refusing it
/// once it passes MAX_VIDEO_BYTES. Returns the folder and the size.
async function receive(body: ReadableStream<Uint8Array>): Promise<{ dir: string; file: string; size: number }> {
  const dir = await mkdtemp(join(tmpdir(), 'schierco-video-'))
  const file = join(dir, 'upload')
  let size = 0
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length
      if (size > MAX_VIDEO_BYTES) done(new VideoRefusal(`The video is larger than the ${MAX_VIDEO_BYTES / 1024 / 1024} MB taken`))
      else done(null, chunk)
    },
  })
  try {
    await pipeline(Readable.fromWeb(body as import('node:stream/web').ReadableStream), count, createWriteStream(file))
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
  return { dir, file, size }
}

/// What a file's first bytes say it is: an MP4 or MOV (an ISO media file),
/// a WebM (Matroska), or neither.
async function container(file: string): Promise<'.mp4' | '.mov' | '.webm' | null> {
  const handle = await open(file, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0)
    const b = buffer.subarray(0, bytesRead)
    if (b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return '.webm'
    const box = b.subarray(4, 8).toString('latin1')
    if (box === 'ftyp') return b.subarray(8, 12).toString('latin1') === 'qt  ' ? '.mov' : '.mp4'
    // Older QuickTime files start with another atom.
    if (['moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) return '.mov'
    return null
  } finally {
    await handle.close()
  }
}

/// Takes an uploaded video from [body]: stores it privately, records it as
/// processing and queues its conversion. Returns the path a post uses for
/// it, `/media/video/{id}.mp4`, which plays once the conversion is done.
/// Throws VideoRefusal for one too large or not a video.
export async function uploadVideo(body: ReadableStream<Uint8Array>, name: string, post?: string): Promise<{ path: string; bytes: number }> {
  const got = await receive(body)
  try {
    if (!got.size) throw new VideoRefusal(`${name || 'The video'} is empty`)
    const kind = await container(got.file)
    if (!kind) throw new VideoRefusal(`${name || 'The file'} is not an MP4, MOV or WebM video`)
    const id = `${Math.floor(Date.now() / 1000)}-${randomBytes(4).toString('hex')}`
    const key = `${VIDEOS}${id}.mp4`
    const source = `${VIDEO_SOURCES}${id}${kind}`
    await storage().put(source, Readable.toWeb(createReadStream(got.file)) as ReadableStream<Uint8Array>, got.size, TYPES[kind]!)
    await db.media.create({ data: { key, kind: 'video', format: 'mp4', status: 'processing', source, bytes: got.size } })
    if (post) await attachUpload(post, key)
    queue(key, got)
    return { path: `/media/${key}`, bytes: got.size }
  } catch (error) {
    await rm(got.dir, { recursive: true, force: true })
    throw error
  }
}

// ---------------------------------------------------------------------------
// Upload addresses, for the MCP
//
// An MCP call is one JSON body, no place for 500 MB, so upload_video hands
// out an address the file is PUT to instead (curl -T), good for an hour and
// signed (src/routes/api/upload/video.ts): with MCP_TOKEN, or for an app the
// owner allowed (src/server/oauth.ts) with its grant's key, so the address
// stops working when the grant does.

const UPLOAD_URL_MS = 60 * 60 * 1000

const signature = (name: string, expires: number, secret: string) => createHmac('sha256', secret).update(`video-upload\n${name}\n${expires}`).digest('base64url')

/// Where a video named [name] may be PUT for the next hour, under [base],
/// or null when there is nothing to sign with: neither [access] (the app
/// asking) nor MCP_TOKEN. With [post] (an id), the video is put in that
/// post's media tray; the post is signed with the rest.
export function videoUploadUrl(base: string, name: string, now = Date.now(), post?: string, access?: Access | null): { url: string; expires: Date } | null {
  const secret = access?.key ?? process.env.MCP_TOKEN
  if (!secret) return null
  const expires = now + UPLOAD_URL_MS
  const url = new URL('/api/upload/video', base)
  if (access) url.searchParams.set('grant', access.grantId)
  url.searchParams.set('name', name)
  if (post) url.searchParams.set('post', post)
  url.searchParams.set('expires', String(expires))
  url.searchParams.set('sig', signature(post ? `${name}\n${post}` : name, expires, secret))
  return { url: url.href, expires: new Date(expires) }
}

/// Whether [url] is one videoUploadUrl made and still good: its name and
/// the post it is for, or null. One made for an app needs the [access] its
/// grant gives now.
export function checkVideoUploadUrl(url: URL, now = Date.now(), access: Access | null = null): { name: string; post: string | null } | null {
  const secret = url.searchParams.has('grant') ? access?.key : process.env.MCP_TOKEN
  const name = url.searchParams.get('name') ?? ''
  const post = url.searchParams.get('post') || null
  const expires = Number(url.searchParams.get('expires'))
  const sig = url.searchParams.get('sig') ?? ''
  if (!secret || !Number.isFinite(expires) || expires < now) return null
  const want = Buffer.from(signature(post ? `${name}\n${post}` : name, expires, secret))
  const got = Buffer.from(sig)
  return want.length === got.length && timingSafeEqual(want, got) ? { name, post } : null
}

/// What a post can say of the video at [key]: whether it plays yet, its
/// poster and size, and why it failed.
export async function videoStatus(key: string) {
  const row = await db.media.findUnique({ where: { key } })
  if (!row || row.kind !== 'video') return null
  return {
    path: `/media/${row.key}`,
    status: row.status,
    poster: row.poster ? `/media/${row.poster}` : null,
    width: row.width,
    height: row.height,
    duration: row.duration,
    bytes: row.bytes,
    error: row.error,
  }
}

// ---------------------------------------------------------------------------
// Converting, one at a time

/// Conversions waiting or running, by key, with the uploaded file when it
/// is still on this machine.
const jobs = new Map<string, Promise<void>>()
let chain: Promise<void> = Promise.resolve()
let resumed = false

function queue(key: string, local?: { dir: string; file: string }) {
  if (jobs.has(key)) {
    if (local) void rm(local.dir, { recursive: true, force: true })
    return
  }
  const job = chain.then(() => convert(key, local)).finally(() => jobs.delete(key))
  chain = job.catch(() => {})
  jobs.set(key, job)
}

/// Picks up conversions a restart cut short (a deploy, say): every video
/// still processing that this process is not already converting. Called
/// whenever the site looks at media, so the first page after a start does
/// it; once.
export function resumeVideos() {
  if (resumed) return
  resumed = true
  db.media
    .findMany({ where: { kind: 'video', status: 'processing' }, select: { key: true } })
    .then((rows) => rows.forEach((row) => queue(row.key)))
    .catch((error) => {
      resumed = false
      console.error('video: looking for conversions to resume failed:', error)
    })
}

/// When this process's queue is empty: for the tests.
export const videosIdle = async () => {
  while (jobs.size) await Promise.allSettled([...jobs.values()])
}

async function convert(key: string, local?: { dir: string; file: string }) {
  const row = await db.media.findUnique({ where: { key } })
  if (!row || row.status !== 'processing' || !row.source) {
    if (local) await rm(local.dir, { recursive: true, force: true })
    return
  }
  const dir = local?.dir ?? (await mkdtemp(join(tmpdir(), 'schierco-video-')))
  try {
    let input = local?.file
    if (!input || !(await stat(input).catch(() => null))) {
      input = join(dir, 'upload')
      const object = await storage().get(row.source)
      if (!object) throw new Error(`the uploaded file ${row.source} is not in storage`)
      await pipeline(Readable.fromWeb(object.body as import('node:stream/web').ReadableStream), createWriteStream(input))
    }
    const output = join(dir, 'video.mp4')
    const posterFile = join(dir, 'poster.jpg')
    const facts = await describe(input)
    try {
      await ffmpeg(transcodeArgs(input, output, facts.hdr))
    } catch (error) {
      // The HDR mapping needs a filter some builds lack; plain is better
      // than nothing.
      if (!facts.hdr) throw error
      await ffmpeg(transcodeArgs(input, output, false))
    }
    await ffmpeg(['-i', output, '-vf', 'thumbnail=30', '-frames:v', '1', '-q:v', '2', '-y', posterFile])
    const poster = await queued(async () => cleanPoster(await readFile(posterFile)))
    const posterKey = key.replace(/\.mp4$/, '.jpg')
    await storage().put(posterKey, poster.bytes, poster.bytes.byteLength, 'image/jpeg')
    await recordImage(posterKey, poster.facts, poster.bytes.byteLength)
    const size = (await stat(output)).size
    await storage().put(key, Readable.toWeb(createReadStream(output)) as ReadableStream<Uint8Array>, size, 'video/mp4')
    await db.media.update({
      where: { key },
      data: { status: 'ready', poster: posterKey, width: poster.facts.width, height: poster.facts.height, duration: facts.duration, bytes: size, error: null, ...(facts.takenAt ? { takenAt: facts.takenAt } : {}) },
    })
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 1000)
    console.error(`video: converting ${key} failed: ${reason}`)
    await db.media.update({ where: { key }, data: { status: 'failed', error: reason } }).catch(() => {})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/// The longest a conversion may take before it is stopped.
const MAX_RUN_MS = 60 * 60 * 1000

/// Runs ffmpeg with [args] at the lowest priority. Throws with the end of
/// what it said when it fails.
async function ffmpeg(args: string[]): Promise<string> {
  const { code, said } = await run(args)
  if (code !== 0) throw new Error(`ffmpeg failed (${code ?? 'killed'}): ${said.trim().split('\n').slice(-6).join(' / ')}`)
  return said
}

/// Runs ffmpeg with [args] at the lowest priority: its exit code and the
/// end of what it said.
function run(args: string[]): Promise<{ code: number | null; said: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    if (child.pid) {
      try {
        setPriority(child.pid, 19)
      } catch {}
    }
    let said = ''
    child.stderr.on('data', (d) => {
      said = (said + d).slice(-20000)
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), MAX_RUN_MS)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`ffmpeg could not be started (${error.message})`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, said })
    })
  })
}

/// What ffmpeg says of [input] when asked to do nothing with it (which it
/// calls a failure): its length, whether its picture is HDR (an iPhone's
/// HLG, or PQ), and when it was taken, the one thing kept from its metadata.
async function describe(input: string): Promise<{ duration: number | null; hdr: boolean; takenAt: Date | null }> {
  const { said } = await run(['-i', input])
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(said)
  const video = said.split('\n').find((line) => /Stream #.*Video:/.test(line)) ?? said
  if (!/Video:/.test(said)) throw new Error('the file has no video stream ffmpeg can read')
  return {
    duration: m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null,
    hdr: /arib-std-b67|smpte2084/.test(video),
    takenAt: videoTakenAt(said),
  }
}

/// ffmpeg's arguments for the MP4 readers get: the first video and audio
/// streams only, rotated upright, fitting 1920 × 1080 (or 1080 × 1920
/// upright) and never enlarged, H.264 High in 8-bit 4:2:0 with AAC,
/// faststart, and every bit of metadata and every other stream dropped.
export function transcodeArgs(input: string, output: string, hdr: boolean): string[] {
  const fit =
    "scale=w='min(iw,if(gte(iw,ih),1920,1080))':h='min(ih,if(gte(iw,ih),1080,1920))':force_original_aspect_ratio=decrease:force_divisible_by=2"
  const tonemap = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv'
  return [
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-map_metadata', '-1', '-map_chapters', '-1',
    '-vf', [hdr ? tonemap : null, fit, 'format=yuv420p'].filter(Boolean).join(','),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-profile:v', 'high',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-threads', '4',
    '-metadata:s:v:0', 'rotate=0',
    '-movflags', '+faststart',
    '-f', 'mp4', '-y', output,
  ]
}
