// The Go site's SVGs (frontend/images, served at /static/images), which its
// templates inlined into the page; inlined here the same way.

import cheers from '../../public/static/images/icons/cheers.svg?raw'
import email from '../../public/static/images/icons/email.svg?raw'
import hn from '../../public/static/images/icons/hn.svg?raw'
import link from '../../public/static/images/icons/link.svg?raw'
import reddit from '../../public/static/images/icons/reddit.svg?raw'
import twitter from '../../public/static/images/icons/twitter.svg?raw'

export const svgs = { cheers, email, hn, link, reddit, twitter }
export type IconName = keyof typeof svgs
