const NAMED: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    hellip: '…',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    laquo: '«',
    raquo: '»',
    bull: '•',
    middot: '·',
    copy: '©',
    reg: '®',
    trade: '™',
    euro: '€',
    pound: '£',
    yen: '¥',
    cent: '¢',
    deg: '°',
    times: '×',
    shy: '',
    zwnj: '',
    zwj: '',
}

const codePoint = (value: number) => {
    if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return '�'
    return String.fromCodePoint(value)
}

/** HTML character references: the common named ones and every numeric one. */
export function decodeEntities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);?/gi, (match, entity: string) => {
        if (entity[0] === '#')
            return codePoint(
                entity[1] === 'x' || entity[1] === 'X'
                    ? Number.parseInt(entity.slice(2), 16)
                    : Number.parseInt(entity.slice(1), 10),
            )
        return NAMED[entity.toLowerCase()] ?? match
    })
}

const REMOVED = /<(script|style|noscript|template|svg|iframe|canvas|object|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const CHROME = /<(nav|footer|header|aside|form|button|dialog)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const BLOCK =
    /<\/?(p|div|section|article|main|h[1-6]|ul|ol|table|thead|tbody|tr|blockquote|pre|dl|dt|dd|figure|figcaption|address|details|summary)\b[^>]*>/gi

const withoutNoise = (html: string) => html.replace(/<!--[\s\S]*?-->/g, ' ').replace(REMOVED, ' ')

/** The inside of the first `<tag>` … last `</tag>`, when the page has one. */
function inner(html: string, tag: string): string | undefined {
    const open = new RegExp(`<${tag}\\b[^>]*>`, 'i').exec(html)
    if (!open) return undefined
    const close = html.toLowerCase().lastIndexOf(`</${tag}`)
    if (close <= open.index) return undefined
    return html.slice(open.index + open[0].length, close)
}

/** Every tag removed, repeated until nothing changes, so nested fragments (`<scr<b>ipt>`) cannot rebuild one; a stray `<` or `>` left over is dropped. */
function stripTags(html: string): string {
    let text = html
    let previous: string
    do {
        previous = text
        text = text.replace(/<[^<>]*>/g, '')
    } while (text !== previous)
    return text.replace(/[<>]/g, '')
}

function flatten(html: string): string {
    const text = html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<hr\b[^>]*>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<\/(td|th)\s*>/gi, ' ')
        .replace(BLOCK, '\n')
    return decodeEntities(stripTags(text))
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t\f\v ]+/g, ' ')
        .split('\n')
        .map(line => line.trim())
        .join('\n')
        .replace(/\n(- \n)+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

/** The text of an HTML fragment (a job description): lines and list items kept, tags and scripts gone. */
export function htmlToText(html: string): string {
    return flatten(withoutNoise(html))
}

/**
 * The readable text of a whole page: without scripts, styles, navigation,
 * header, footer, forms; the `<main>` or `<article>` when they hold enough of it.
 */
export function pageText(html: string): string {
    const body = inner(withoutNoise(html), 'body') ?? withoutNoise(html)
    const clean = body.replace(CHROME, '\n')
    for (const tag of [
        'main',
        'article',
    ]) {
        const part = inner(clean, tag)
        const text = part === undefined ? '' : flatten(part)
        if (text.length >= 200) return text
    }
    return flatten(clean)
}

export type JobPosting = {
    title: string
    company: string
    location: string
    description: string
}

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const typeIs = (node: Record<string, unknown>, type: string) => {
    const value = node['@type']
    return Array.isArray(value) ? value.includes(type) : value === type
}

function* nodes(value: unknown, depth = 0): Generator<Record<string, unknown>> {
    if (depth > 6 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) {
        for (const item of value) yield* nodes(item, depth + 1)
        return
    }
    const node = value as Record<string, unknown>
    yield node
    if (node['@graph']) yield* nodes(node['@graph'], depth + 1)
}

const placeOf = (value: unknown): string => {
    const first = Array.isArray(value) ? value[0] : value
    if (!first || typeof first !== 'object') return str(first)
    const address = (first as Record<string, unknown>).address
    if (!address || typeof address !== 'object') return str(address)
    const parts = address as Record<string, unknown>
    return [
        parts.addressLocality,
        parts.addressRegion,
        parts.addressCountry,
    ]
        .map(part => (part && typeof part === 'object' ? str((part as Record<string, unknown>).name) : str(part)))
        .filter(Boolean)
        .join(', ')
}

/** The first schema.org `JobPosting` of the page's JSON-LD blocks, its description as text. */
export function jsonLdJobPosting(html: string): JobPosting | undefined {
    const blocks = html.matchAll(
        /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi,
    )
    for (const [, json] of blocks) {
        let data: unknown
        try {
            data = JSON.parse((json ?? '').trim())
        } catch {
            continue
        }
        for (const node of nodes(data)) {
            if (!typeIs(node, 'JobPosting')) continue
            const raw = str(node.description)
            // Some sites escape the HTML of the description once more.
            const description = htmlToText(/&lt;\/?[a-z]/i.test(raw) ? decodeEntities(raw) : raw)
            if (!description) continue
            const organization = node.hiringOrganization
            return {
                title: decodeEntities(str(node.title)),
                company: decodeEntities(
                    organization && typeof organization === 'object'
                        ? str((organization as Record<string, unknown>).name)
                        : str(organization),
                ),
                location: placeOf(node.jobLocation),
                description,
            }
        }
    }
    return undefined
}

/** The vacancy as text: its title, company and location lines over the description. */
export function postingText(posting: Partial<JobPosting> & Pick<JobPosting, 'description'>): string {
    return [
        posting.title,
        posting.company,
        posting.location,
    ]
        .map(line => line?.trim())
        .filter(Boolean)
        .concat(
            posting.description.trim()
                ? [
                      '',
                      posting.description.trim(),
                  ]
                : [],
        )
        .join('\n')
        .trim()
}
