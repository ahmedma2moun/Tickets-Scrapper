import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

const TAZKARTI_URL = process.env.TAZKARTI_URL || 'https://www.tazkarti.com/#/matches'
const TEAM_NAME = process.env.TEAM_NAME || ''
// Never read by the scraper, so not worth the memory. Stylesheets stay: the "View More" check needs them.
const SKIPPED_RESOURCES = new Set(['image', 'media', 'font'])

function slugify(str) {
  return str.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^\w\-]/g, '')
}

function buildMatchId(homeTeam, awayTeam, date) {
  return `${slugify(homeTeam)}-vs-${slugify(awayTeam)}-${slugify(date)}`
}

async function clickViewMoreUntilDone(page) {
  const MAX_CLICKS = 20
  for (let i = 0; i < MAX_CLICKS; i++) {
    const btn = page.locator('button.button-blue', { hasText: /view more/i }).first()
    if (await btn.count() === 0) {
      console.log('[watcher] No "View More" button — all matches loaded')
      break
    }

    const isDisabled = await btn.evaluate(el => {
      if (el.disabled) return true
      if (el.classList.contains('disabled')) return true
      if (el.getAttribute('aria-disabled') === 'true') return true
      return parseFloat(getComputedStyle(el).opacity) < 0.5
    }).catch(() => true)

    if (isDisabled) {
      console.log('[watcher] "View More" is disabled — stopping')
      break
    }

    console.log(`[watcher] Clicking "View More" (#${i + 1})`)
    await btn.click()
    await page.waitForTimeout(1500)
  }
}

async function extractMatchData(page) {
  const selector = '.all-matches .match'
  const count = await page.locator(selector).count()
  console.log(`[watcher] Found ${count} match card(s)`)

  if (count === 0) {
    console.log('[watcher] No cards found — check the page loaded correctly')
    return []
  }

  const cards = await page.$$eval(selector, (cards) =>
    cards.map(card => {
      const homeTeam = card.querySelector('.team-names > .team-name.first')?.innerText.trim() ?? ''
      const awayTeam = card.querySelector('.team-name-holder .team-name.second')?.innerText.trim() ?? ''
      const date = card.querySelector('.one-block.when .info .first')?.innerText.trim() ?? ''
      const time = (card.querySelector('.one-block.when .info .second')?.innerText ?? '').replace(/^Time\s*:\s*/i, '').trim()
      const venue = (card.querySelector('.one-block.stadium .info, .one-block.where .info .second, .one-block.venue .info .second, .one-block.location .info .second, .one-block.where .info, .one-block.venue .info, .one-block.location .info')?.innerText ?? '')
        .replace(/^(venue|stadium|location|place)\s*:\s*/i, '')
        .trim()
      const competition = card.querySelector('.bottom .one:first-child .second')?.innerText.trim() ?? ''
      const status = card.querySelector('.bottom .status')?.innerText.trim() ?? ''
      return { homeTeam, awayTeam, date, time, venue, competition, status }
    })
  )

  cards.forEach((c, i) =>
    console.log(`[watcher]   ${i + 1}. "${c.homeTeam}" vs "${c.awayTeam}" | ${c.date} ${c.time} | ${c.competition} | ${c.status}`)
  )

  return cards
}

export async function scrapeMatches() {
  let browser = null
  // Everything Playwright and Chromium write during this run goes in here, and is deleted with it.
  // Changing TMPDIR process-wide is safe because server.js runs one check at a time.
  const previousTmp = process.env.TMPDIR
  const runDir = await mkdtemp(join(tmpdir(), 'watcher-run-'))
  try {
    process.env.TMPDIR = runDir
    console.log('[watcher] Launching browser')
    browser = await chromium.launch({
      headless: true,
      timeout: 60000,
      env: { ...process.env, HOME: runDir },
    })

    const page = await browser.newPage()
    await page.route('**/*', route =>
      SKIPPED_RESOURCES.has(route.request().resourceType()) ? route.abort() : route.continue()
    )
    const baseUrl = TAZKARTI_URL.split('#')[0]

    console.log(`[watcher] Navigating to ${baseUrl}`)
    await page.goto(baseUrl, { waitUntil: 'networkidle' })

    console.log('[watcher] Pushing hash route #/matches')
    await page.evaluate(() => { window.location.hash = '/matches' })
    await page.waitForTimeout(3000)
    console.log(`[watcher] URL: ${page.url()}`)

    await clickViewMoreUntilDone(page)

    const rawCards = await extractMatchData(page)
    const teamLower = TEAM_NAME.toLowerCase()

    const matches = rawCards
      .map(card => ({
        id: buildMatchId(card.homeTeam, card.awayTeam, card.date),
        homeTeam: card.homeTeam,
        awayTeam: card.awayTeam,
        date: card.date,
        time: card.time,
        venue: card.venue,
        competition: card.competition,
        status: card.status,
        ticketUrl: TAZKARTI_URL,
      }))
      .filter(m => m.homeTeam || m.awayTeam)
      .filter(m => {
        if (!teamLower) return true
        return m.homeTeam.toLowerCase().includes(teamLower) || m.awayTeam.toLowerCase().includes(teamLower)
      })

    console.log(`[watcher] ${matches.length} match(es) after filtering for "${TEAM_NAME}"`)
    return matches
  } finally {
    try {
      if (browser) {
        await browser.close()
        console.log('[watcher] Browser closed')
      }
    } finally {
      if (previousTmp === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = previousTmp
      await rm(runDir, { recursive: true, force: true })
        .catch(err => console.log(`[watcher] Could not delete ${runDir}: ${err.message}`))
    }
  }
}
