// Draft copy for the site. Meant to be rewritten together with Ângelo.
// Keep personal contact details out of this file: the repo is public.

// Page text lives in copy.ts (English and Portuguese).
export const SITE = {
  email: 'angeloocana@gmail.com',
}

export type SocialId = 'github' | 'instagram' | 'x' | 'youtube' | 'facebook' | 'pluralsight'

// Social links. Most come from the old site (2017); Instagram added in 2026. The hero shows the main
// ones; `footOnly` ones (Facebook, Pluralsight) are listed only in the footer (Ângelo's call).
export const SOCIALS: { id: SocialId; label: string; url: string; footOnly?: boolean }[] = [
  { id: 'github', label: 'GitHub', url: 'https://github.com/angeloocana' },
  { id: 'instagram', label: 'Instagram', url: 'https://www.instagram.com/angeloocanamartins' },
  { id: 'x', label: 'X · Twitter', url: 'https://x.com/ocanaangelo' },
  { id: 'youtube', label: 'YouTube', url: 'https://youtube.com/ocanaangelo' },
  { id: 'facebook', label: 'Facebook', url: 'https://facebook.com/angeloocanadev', footOnly: true },
  { id: 'pluralsight', label: 'Pluralsight', url: 'https://pluralsight.com/profile/ocanaangelo', footOnly: true },
]
