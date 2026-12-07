// The editor's small line icons, drawn in the text's colour.

const PATHS = {
  back: 'M10 3.5 5.5 8l4.5 4.5',
  chevron: 'M6 3.5 10.5 8 6 12.5',
  check: 'M3 8.5 6.5 12 13 4.5',
  image: 'M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10 6.5a.5.5 0 1 0 0-.01',
  eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  pencil: 'M10.5 2.5l3 3-8 8H2.5v-3zM9 4l3 3',
  expand: 'M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9',
  shrink: 'M13.5 2.5 9.5 6.5M9.5 3v3.5H13M2.5 13.5l4-4M3 9.5h3.5V13',
  alert: 'M8 1.5 15 14H1zM8 6v3.5M8 11.5v.5',
  widget: 'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM11.25 9v4.5M9 11.25h4.5',
  plus: 'M8 2.5v11M2.5 8h11',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.25 10.25 13.5 13.5',
  upload: 'M8 11V2.5M4.5 6 8 2.5 11.5 6M2.5 10.5v3h11v-3',
  publish: 'M8 13.5V5M4.5 8.5 8 5l3.5 3.5M2.5 2.5h11',
  unpublish: 'M8 2.5V11M4.5 7.5 8 11l3.5-3.5M2.5 13.5h11',
  sliders: 'M2.5 4.5h11M2.5 11.5h11M5.5 3v3M10.5 10v3',
  close: 'M4 4l8 8M12 4l-8 8',
  forward: 'M6 3.5 10.5 8 6 12.5',
  gallery: 'M2.5 5h8.5v8.5H2.5zM5 2.5h8.5V11',
  large: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.5 4.5M2.5 13.5 7 9',
}

export type IconName = keyof typeof PATHS

export function Ico({ name }: { name: IconName }) {
  return (
    <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
