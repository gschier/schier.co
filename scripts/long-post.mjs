// A long post written on a phone, for scripts/editor-check.mjs: 22 photos
// of mixed orientation, a video, long captions, a long address on one line,
// headings and a widget fence. The photos and the video are made here and
// uploaded through the editor's own upload (signed in as [request]'s
// session), so they land in the local storage and the media table like any
// upload. Returns the markdown and the keys uploaded, for the check to
// remove after.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpeg from 'ffmpeg-static'
import sharp from 'sharp'

/// Width by height, as phone photos come: upright, sideways, square, a
/// panorama and a tall screenshot.
const SHAPES = [
  [1500, 2000],
  [2000, 1500],
  [1500, 2000],
  [1600, 1600],
  [2000, 1500],
  [2400, 800],
  [1500, 2000],
  [900, 1950],
  [2000, 1500],
  [1500, 2000],
  [2000, 1125],
  [1500, 2000],
  [2000, 1500],
  [1500, 2000],
  [1600, 1600],
  [2000, 1500],
  [1500, 2000],
  [2000, 1500],
  [1125, 2000],
  [2000, 1500],
  [1500, 2000],
  [2000, 1500],
]

const HUES = [28, 200, 120, 340, 45, 260, 10, 180]

/// A JPEG [width] by [height]: a gradient with its number on it.
function photo(n, width, height) {
  const hue = HUES[n % HUES.length]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},45%,32%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <text x="50%" y="55%" font-family="Helvetica" font-size="${Math.round(Math.min(width, height) / 3)}" font-weight="700" fill="white" text-anchor="middle">${n + 1}</text>
  </svg>`
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer()
}

/// A three-second MP4 from ffmpeg's test pattern.
function clip() {
  const dir = mkdtempSync(join(tmpdir(), 'long-post-'))
  const file = join(dir, 'clip.mp4')
  try {
    const run = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', file])
    if (run.status !== 0) throw new Error(`ffmpeg: ${run.stderr}`)
    return readFileSync(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const PARAGRAPH = [
  'The quad rows went together first: four strips of walnut and maple, glued, planed and cut again across the grain so the squares line up from one row to the next.',
  'Each glue-up wanted the cauls, the clamps and a damp rag, and each one left a line of squeeze-out to scrape off before the next could go on.',
  'With the board flat on the bench the wheel recesses came next, drilled on the drill press with the Forstner bit and a fence clamped to the table.',
].join(' ')

const CAPTION = 'The second glue-up, with every clamp in the shop on it and the cauls waxed so they would not stick, seen from the end of the bench before the squeeze-out was scraped off'

const ADDRESS = `https://example.com/woodworking/cutting-boards/quad/${'glue-up-and-clamps-and-cauls-'.repeat(8)}end`

/// Uploads the photos and the video and returns the post's markdown and the
/// storage keys made.
export async function longPost(request, base) {
  const keys = []
  const urls = []
  for (const [n, [width, height]] of SHAPES.entries()) {
    const res = await request.post(`${base}/api/admin/upload`, { multipart: { file: { name: `IMG_${4000 + n}.jpg`, mimeType: 'image/jpeg', buffer: await photo(n, width, height) } } })
    if (!res.ok()) throw new Error(`upload ${n}: ${res.status()} ${await res.text()}`)
    const { url } = await res.json()
    urls.push(url)
    keys.push(url.slice('/media/'.length))
  }
  const res = await request.post(`${base}/api/admin/upload?name=clip.mp4`, { data: clip(), headers: { 'content-type': 'video/mp4' } })
  if (!res.ok()) throw new Error(`video upload: ${res.status()} ${await res.text()}`)
  const video = (await res.json()).url
  keys.push(video.slice('/media/'.length))

  const lines = ['A cutting board for my sister, made from offcuts over three weekends.', '']
  for (const [n, url] of urls.entries()) {
    if (n % 4 === 0) lines.push(`## Part ${n / 4 + 1}: ${['The rows', 'The quad', 'The wheels', 'The jig', 'The finish', 'The end'][n / 4]}`, '')
    if (n % 2 === 0) lines.push(PARAGRAPH, '')
    lines.push(n % 3 === 0 ? `![${CAPTION}](${url})` : `![IMG_${4000 + n}.jpg](${url})`, '')
    if (n === 6) lines.push(`The plans came from ${ADDRESS} and were changed a lot.`, '', ADDRESS, '')
    if (n === 9) lines.push(`![The board turning on the lazy Susan, a short clip](${video})`, '')
    if (n === 12) lines.push('```widget hello@1', 'count: 4', '```', '')
  }
  lines.push('## The end', '', PARAGRAPH, '', 'That is the board.', '')
  return { markdown: lines.join('\n'), keys }
}
