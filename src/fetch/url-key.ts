import { isIP } from 'node:net'
import { routeVacancyUrl } from './fetch-routes.js'

/** Query params that only say where a click came from, never which vacancy. */
const trackingParams = new Set([
    'gclid',
    'gh_src',
    'lever-source',
    'lever-origin',
    'fbclid',
    'ref',
    'source',
    'src',
    'trk',
])

const isTracking = (name: string) => {
    const lower = name.toLowerCase()
    return lower.startsWith('utm_') || trackingParams.has(lower)
}

/**
 * The one link of a job on a board with a public API, whatever page or query
 * the person copied it with: Ashby's `/application` page, Lever's `/apply`,
 * Greenhouse's embed or `gh_jid` on a company page all lead to the same job.
 * Ids that the boards treat without case (Ashby, Lever) are lowercased.
 */
function boardKey(input: string): string | undefined {
    const route = routeVacancyUrl(input)
    switch (route.kind) {
        case 'greenhouse':
            return `https://boards.greenhouse.io/${route.board.toLowerCase()}/jobs/${route.jobId}`
        case 'lever':
            return `https://jobs.lever.co/${route.company.toLowerCase()}/${route.postingId.toLowerCase()}`
        case 'ashby':
            return `https://jobs.ashbyhq.com/${route.org.toLowerCase()}/${route.jobId.toLowerCase()}`
        case 'workable':
            return `https://apply.workable.com/${route.account.toLowerCase()}/j/${route.shortcode.toUpperCase()}`
        default:
            return undefined
    }
}

/**
 * The key a vacancy link is found again by: for a job board with a public API,
 * the board's own link of the job (`boardKey`); else `https:` (`httpsLink`) and the host lowercased, no
 * `www.`, no fragment, no credentials, no tracking params, the rest sorted, no
 * trailing slash. Only http and https; anything else throws.
 */
export function vacancyUrlKey(input: string): string {
    const scheme = new URL(input).protocol.toLowerCase()
    if (scheme !== 'http:' && scheme !== 'https:') throw new Error(`not an http(s) link: ${scheme}`)
    // http and https of a page are one vacancy; links are read on https only.
    const url = new URL(httpsLink(input))
    const board = boardKey(url.href)
    if (board) return board
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    const port = url.port ? `:${url.port}` : ''
    const path = url.pathname.replace(/\/+$/, '')
    const params = [
        ...url.searchParams,
    ]
        .filter(([name]) => !isTracking(name))
        .sort(([a, x], [b, y]) => (a === b ? compare(x, y) : compare(a, b)))
    const query = new URLSearchParams(params).toString()
    return `${url.protocol}//${host}${port}${path}${query ? `?${query}` : ''}`
}

/**
 * An `http:` link as `https:` (port 80 dropped); any other link as it was. An IP
 * address or `localhost` stays: never read in production, it is a test's stand-in.
 */
export function httpsLink(input: string): string {
    if (!/^http:/i.test(input)) return input
    const url = new URL(input)
    if (url.hostname === 'localhost' || isIP(url.hostname.replace(/^\[|\]$/g, '')) !== 0) return input
    url.protocol = 'https:'
    if (url.port === '80') url.port = ''
    return url.href
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
