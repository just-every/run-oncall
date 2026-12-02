import type { EditionIdentity } from './base/identity'
import branding from './branding.json'

const product = 'Oncall'

export const identity: EditionIdentity = {
  product,
  get deployment() {
    // Keep the public installation name on the root element so the HTML
    // rewriter and React share it without inserting a child during hydration.
    const name = typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-oncall-installation')
    return (name ?? branding.name)?.trim() || product
  },
  purpose: "{deployment}'s rota and incident coordination, in one private workspace.",
  tagline: "Oncall shows who's on now, who's next and exactly when they hand over.",
  signInPath: '/signin',
  runSite: 'https://run-oncall.com',
  installedHome: 'lobby',
  theme: '/rer-theme.css',
  mark: '/brand/mark-paper.svg',
  band: '/brand/band.svg',
  fonts: '/fonts/fonts.css',
  accentColor: branding.primaryColor,
}

export const installationName = () => identity.deployment?.trim() || identity.product;
export const installationTitle = () => installationName() === identity.product ? identity.product : `${installationName()} · ${identity.product}`;
