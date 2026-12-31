// A post's own colors (BRIEF.md, Mono and post colors): from the one accent
// chosen for it, the page's whole palette, light and dark. The site's own
// palette is in src/styles.css; this makes the same seven colors in another
// hue, each as light or dark as rust's is, so type, texture and contrast
// stay the same on every page. The accent itself is kept as it was chosen
// where it reads well as a link, and is made darker (or, on dark, lighter)
// only as far as it takes to.

/// The site's own accent, which a post with none has.
export const RUST = '#993f22'

/// [value] as an accent is stored: #rrggbb in lower case, or empty for none.
/// Null for anything else.
export function cleanAccent(value: string): string | null {
  const hex = value.trim().toLowerCase()
  return hex === '' || /^#[0-9a-f]{6}$/.test(hex) ? hex : null
}

/// The stylesheet's variables for the page's colors.
export type Palette = Record<'--paper' | '--ink' | '--quiet' | '--line' | '--rule' | '--plate' | '--link', string>

/// OKLCH: how light (0 to 1), how much color, and which (degrees).
type Color = { l: number; c: number; h: number }
type Rgb = [number, number, number]

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const fromLinear = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)

function parse(hex: string): Color {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as Rgb
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, c: Math.hypot(x, y), h: (Math.atan2(y, x) * 180) / Math.PI }
}

/// [color] in linear sRGB, past 0 or 1 where a screen cannot show it.
function linear({ l: light, c, h }: Color): Rgb {
  const x = c * Math.cos((h * Math.PI) / 180)
  const y = c * Math.sin((h * Math.PI) / 180)
  const l = (light + 0.3963377774 * x + 0.2158037573 * y) ** 3
  const m = (light - 0.1055613458 * x - 0.0638541728 * y) ** 3
  const s = (light - 0.0894841775 * x - 1.291485548 * y) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
}

const shows = (color: Color) => linear(color).every((c) => c > -0.0005 && c < 1.0005)

/// [color] as #rrggbb, with only as much color as a screen can show.
function hex(color: Color): string {
  let most = color.c
  if (!shows(color)) {
    let least = 0
    for (let i = 0; i < 20; i++) {
      const c = (least + most) / 2
      if (shows({ ...color, c })) least = c
      else most = c
    }
    most = least
  }
  return `#${linear({ ...color, c: most })
    .map((c) => Math.round(fromLinear(Math.min(1, Math.max(0, c))) * 255).toString(16).padStart(2, '0'))
    .join('')}`
}

/// WCAG's contrast between two #rrggbb colors, 1 to 21.
export function contrast(a: string, b: string): number {
  const [x, y] = [a, b].map((color) => {
    const [r, g, bl] = [1, 3, 5].map((i) => toLinear(parseInt(color.slice(i, i + 2), 16) / 255)) as Rgb
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }) as [number, number]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/// Rust's colors but the accent, [how light, how much color] in each theme.
const SHADES = {
  light: { paper: [0.98, 0.0068], ink: [0.27, 0.022], quiet: [0.489, 0.03], line: [0.879, 0.0145], plate: [0.951, 0.0105] },
  dark: { paper: [0.243, 0.0085], ink: [0.905, 0.018], quiet: [0.715, 0.0256], line: [0.377, 0.0135], plate: [0.284, 0.0095] },
} as const

/// What a link's contrast is at least, on the page and on a code block's
/// ground. WCAG asks 4.5 of text.
const LINK_CONTRAST = 5

function theme(accent: Color, name: 'light' | 'dark') {
  // A gray accent gives gray tints.
  const strength = Math.min(1, accent.c / 0.08)
  const shade = ([l, c]: readonly [number, number]) => hex({ l, c: c * strength, h: accent.h })
  const { paper, ink, quiet, line, plate } = SHADES[name]
  const dark = name === 'dark'
  const ground = shade(plate)
  // As it was chosen, but never so dark (or, on dark, so pale) that it is
  // taken for the text around it.
  const link = { ...accent, l: dark ? Math.min(Math.max(accent.l, 0.72), 0.86) : Math.max(accent.l, 0.36), c: dark ? Math.min(accent.c, 0.14) : accent.c }
  while (contrast(hex(link), ground) < LINK_CONTRAST) link.l += dark ? 0.005 : -0.005
  return { paper: shade(paper), ink: shade(ink), quiet: shade(quiet), line: shade(line), rule: hex({ l: dark ? 0.58 : 0.62, c: accent.c * 0.7, h: accent.h }), plate: ground, link: hex(link) }
}

/// The page's palette for [accent], or null when it is none (or not one),
/// and the page keeps the site's.
export function paletteOf(accent: string): Palette | null {
  const chosen = cleanAccent(accent)
  if (!chosen) return null
  const color = parse(chosen)
  const [light, dark] = [theme(color, 'light'), theme(color, 'dark')]
  return Object.fromEntries((Object.keys(light) as (keyof typeof light)[]).map((name) => [`--${name}`, `light-dark(${light[name]}, ${dark[name]})`])) as Palette
}
