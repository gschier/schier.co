// When a photo or video was taken, read from an upload's own metadata before
// it is stripped (BRIEF.md, Gallery, media tray and large view), for the
// order of a post's media tray. Only the time is read: nothing else in the
// metadata, the place above all, is looked at or kept.

/// The time in a photo's EXIF block (as sharp's metadata gives it, with or
/// without its "Exif" header): DateTimeOriginal, else DateTimeDigitized,
/// else DateTime, at the offset the camera wrote beside it (an iPhone
/// writes one), else read as UTC. Null when there is none or it cannot be
/// read.
export function exifTakenAt(exif: Uint8Array | null | undefined): Date | null {
  if (!exif || exif.byteLength < 14) return null
  try {
    let b = Buffer.from(exif.buffer, exif.byteOffset, exif.byteLength)
    if (b.subarray(0, 6).toString('latin1') === 'Exif\0\0') b = b.subarray(6)
    const order = b.subarray(0, 2).toString('latin1')
    if (order !== 'II' && order !== 'MM') return null
    const le = order === 'II'
    const u16 = (at: number) => (le ? b.readUInt16LE(at) : b.readUInt16BE(at))
    const u32 = (at: number) => (le ? b.readUInt32LE(at) : b.readUInt32BE(at))
    if (u16(2) !== 42) return null

    /// The entries of the directory at [at]: tag to where its value is
    /// and how long.
    const directory = (at: number) => {
      const entries = new Map<number, { type: number; count: number; value: number }>()
      if (at + 2 > b.length) return entries
      const n = u16(at)
      for (let i = 0; i < n && at + 2 + i * 12 + 12 <= b.length; i++) {
        const e = at + 2 + i * 12
        const type = u16(e + 2)
        const count = u32(e + 4)
        // Four bytes or fewer are held in the entry itself.
        const size = type === 2 || type === 1 || type === 7 ? count : type === 3 ? count * 2 : count * 4
        entries.set(u16(e), { type, count, value: size <= 4 ? e + 8 : u32(e + 8) })
      }
      return entries
    }
    const text = (entry: { type: number; count: number; value: number } | undefined) => {
      if (!entry || entry.type !== 2 || entry.value + entry.count > b.length) return null
      return b.subarray(entry.value, entry.value + entry.count).toString('latin1').replace(/\0+$/, '').trim()
    }

    const ifd0 = directory(u32(4))
    const exifAt = ifd0.get(0x8769)
    const sub = exifAt ? directory(u32(exifAt.value)) : new Map()
    const candidates: [string | null, string | null][] = [
      [text(sub.get(0x9003)), text(sub.get(0x9011))],
      [text(sub.get(0x9004)), text(sub.get(0x9012))],
      [text(ifd0.get(0x0132)), text(sub.get(0x9010))],
    ]
    for (const [when, offset] of candidates) {
      const date = when ? exifDate(when, offset) : null
      if (date) return date
    }
    return null
  } catch {
    return null
  }
}

/// "2026:12:06 14:03:22" at "+01:00" (or UTC with no offset) as a Date; null
/// for a blank or impossible one ("0000:00:00 00:00:00").
function exifDate(when: string, offset: string | null): Date | null {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(when)
  if (!m) return null
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number) as [number, number, number, number, number, number]
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null
  let ms = Date.UTC(year, month - 1, day, hour, minute, second)
  const o = offset && /^([+-])(\d{2}):?(\d{2})$/.exec(offset)
  if (o) ms -= (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) * 60_000
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? null : date
}

/// The time in what ffmpeg says of a video (`ffmpeg -i`): an iPhone's
/// com.apple.quicktime.creationdate, which keeps its offset, else the
/// container's creation_time. Null when there is none, or for the zero date
/// some cameras write.
export function videoTakenAt(said: string): Date | null {
  const apple = /com\.apple\.quicktime\.creationdate\s*:\s*(\S+)/.exec(said)?.[1]
  const plain = /^\s*creation_time\s*:\s*(\S+)/m.exec(said)?.[1]
  for (const value of [apple, plain]) {
    if (!value) continue
    const date = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
    if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() > 1970) return date
  }
  return null
}
