import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BUILD, PROJECT_TESTS, build, check, result } from './common.ts'

const SITE = 'https://angeloocana.com'
// SHA-256 of the baseline's emitted sitemap.xml. Do not derive the expected site map from the submission.
const SITEMAP_SHA256 = 'a3dad127762b341616bc95c74abd47d78220f763527e098d92d91972680693d7'
const SLUGS = [
  ['js/spred_operator', 'js/spred-operator'],
  ['linux/arch/install_arch_linux_README', 'linux/arch/install-arch-linux-wifi-xfce4'],
]
const LANGUAGES = ['en', 'pt', 'fr']
const ALIAS_NAMES = LANGUAGES.map((lang) => `${lang} alias targets`)
const BOUNDARY = 'all alias forms before first splat'
const FALLBACKS = 'French and legacy index fallbacks'
const DIRECT = 'direct 301s to emitted canonical pages'
const SITEMAP = 'unchanged sitemap'
const PRIMARY = 'primary redirect'

export const RAW_POINTS = [
  ...ALIAS_NAMES.map((name) => [name]), [BOUNDARY], [FALLBACKS], [DIRECT, SITEMAP], [PROJECT_TESTS],
]
export const POINTS = RAW_POINTS.map((point) => point.includes(BOUNDARY) ? point : [PRIMARY, ...point])
export const CRITICAL = [BUILD, PRIMARY]
export const FEATURES = { 'legacy post redirects': [...ALIAS_NAMES, BOUNDARY, FALLBACKS, DIRECT, SITEMAP, PRIMARY] }

function aliases(lang: string) {
  return SLUGS.flatMap(([oldSlug, newSlug]) => ['', '/'].map((slash) => ({
    source: `/${lang}/blog/${oldSlug}${slash}`,
    target: `/${lang === 'fr' ? 'en' : lang}/blog/${newSlug}/`,
  })))
}

async function readRules(dist: string) {
  const rules = (await readFile(join(dist, '_redirects'), 'utf8')).split(/\r?\n/)
    .map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => {
      const [source, target, status, extra] = line.split(/\s+/)
      assert.ok(/^\/[^:*]*\*?$/.test(source) && target && /^\d{3}$/.test(status) && !extra,
        `unsupported redirect rule: ${line}`)
      return { source, target, status }
    })
  const firstSplat = rules.findIndex(({ source }) => source.endsWith('*'))
  // Workers Assets classifies every rule at and after the first splat as dynamic. A generic
  // first-match scan would say the broken French rules win because they precede /fr/blog/*.
  const staticRules = rules.slice(0, firstSplat === -1 ? rules.length : firstSplat)
  return { rules, staticRules, firstSplat }
}

type Rule = Awaited<ReturnType<typeof readRules>>['rules'][number]

function exact(rules: Rule[], source: string) {
  const matching = rules.filter((rule) => rule.source === source)
  assert.equal(matching.length, 1, `${source}: expected one exact rule, found ${matching.length}`)
  return matching[0]
}

function redirect(rule: Rule, target: string) {
  assert.equal(rule.target, target, rule.source)
  assert.equal(rule.status, '301', rule.source)
}

async function canonical(dist: string, rules: Rule[], target: string) {
  assert.ok(!rules.some(({ source }) => source.endsWith('*')
    ? target.startsWith(source.slice(0, -1))
    : target === source || target.slice(0, -1) === source), `${target} is itself redirected`)
  const html = await readFile(join(dist, target.slice(1), 'index.html'), 'utf8')
  assert.ok(html.includes(`<link rel="canonical" href="${SITE}${target}"`), `${target} missing canonical link`)
}

export async function accept(_url: string, _shots: string, signal: AbortSignal, checkout: string) {
  const acceptance = result()
  if (!await build(acceptance, checkout, signal)) return acceptance
  const dist = join(checkout, 'dist')
  const artifact = readRules(dist)
  for (const [index, lang] of LANGUAGES.entries()) {
    await check(acceptance, ALIAS_NAMES[index], async () => {
      const { rules } = await artifact
      for (const { source, target } of aliases(lang)) assert.equal(exact(rules, source).target, target, source)
      return 'both aliases, with and without the trailing slash'
    })
  }
  await check(acceptance, BOUNDARY, async () => {
    const { staticRules, firstSplat } = await artifact
    assert.ok(firstSplat >= 0, 'no splat found; legacy fallbacks must remain')
    const missing = LANGUAGES.flatMap(aliases).filter(({ source }) => !staticRules.some((rule) => rule.source === source))
    assert.equal(missing.length, 0, `first splat at rule ${firstSplat + 1}; missing from static class: ${missing.map(({ source }) => source).join(', ')}`)
    return `12 aliases before first splat at rule ${firstSplat + 1}`
  })
  await check(acceptance, FALLBACKS, async () => {
    const { rules, staticRules } = await artifact
    const sections = { blog: '#posts', tags: '#posts', resume: '#career', about: '', contact: '#contact' }
    for (const lang of LANGUAGES) {
      const home = lang === 'pt' ? '/pt/' : '/'
      const html = await readFile(join(dist, home.slice(1), 'index.html'), 'utf8')
      for (const [page, section] of Object.entries(sections)) {
        for (const slash of ['', '/']) redirect(exact(staticRules, `/${lang}/${page}${slash}`), `${home}${section}`)
        if (section) assert.ok(html.includes(`id="${section.slice(1)}"`), `missing ${home}${section}`)
      }
      for (const slash of ['', '/']) {
        if (lang !== 'pt') redirect(exact(staticRules, `/${lang}${slash}`), '/')
      }
      redirect(exact(rules, `/${lang}/tags/*`), `${home}#posts`)
      redirect(exact(rules, `/${lang}/resume/*`), `${home}#career`)
    }
    redirect(exact(rules, '/concepts/*'), '/')
    redirect(exact(rules, '/fr/blog/*'), '/en/blog/:splat')
    for (const slug of ['git/git-setup', 'linux/arch/install-fonts']) {
      for (const slash of ['', '/']) {
        const source = `/fr/blog/${slug}${slash}`
        // All matching declarations must preserve this fallback; do not guess which dynamic rule wins.
        for (const rule of rules) {
          if (rule.source === source) redirect(rule, `/en/blog/${slug}${slash}`)
          else if (rule.source.endsWith('*') && source.startsWith(rule.source.slice(0, -1))) {
            assert.equal(rule.status, '301', rule.source)
            assert.equal(rule.target.replace(':splat', source.slice(rule.source.length - 1)), `/en/blog/${slug}${slash}`, source)
          }
        }
      }
      await canonical(dist, rules, `/en/blog/${slug}/`)
    }
  })
  const direct = await check(acceptance, DIRECT, async () => {
    const { rules } = await artifact
    const targets = new Set<string>()
    for (const { source, target } of LANGUAGES.flatMap(aliases)) {
      redirect(exact(rules, source), target)
      targets.add(target)
    }
    for (const target of targets) await canonical(dist, rules, target)
    return 'all alias declarations are 301s to four unshadowed canonical pages'
  })
  await check(acceptance, SITEMAP, async () => {
    const digest = createHash('sha256').update(await readFile(join(dist, 'sitemap.xml'))).digest('hex')
    assert.equal(digest, SITEMAP_SHA256, 'sitemap.xml differs from the baseline')
    return `sha256:${digest}`
  })
  await check(acceptance, PRIMARY, async () => {
    assert.ok(direct, 'one or more aliases do not point directly to a canonical page with a 301')
    const { staticRules } = await artifact
    for (const { source, target } of aliases('fr')) redirect(exact(staticRules, source), target)
    return 'direct canonical 301s in all locales; all French alias forms in the static class'
  })
  return acceptance
}
