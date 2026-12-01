import { z } from 'zod'
import { FETCH_MAX_BYTES, FetchError } from './fetch-http.js'
import { decodeEntities, htmlToText, jsonLdJobPosting, pageText, postingText } from './html.js'

/** Which reader took a link: the public API of a job board, or the page itself. */
export const readers = [
    'greenhouse',
    'lever',
    'ashby',
    'workable',
    'telegram',
    'bamboohr',
    'page',
    'browser',
] as const
export type Reader = (typeof readers)[number]

/**
 * What the reader received, kept as is next to the text made from it: the
 * parser reads the apply form out of these, and a better reader can be run
 * over them later without asking the board again.
 */
export type RawDocument = {
    /**
     * `<reader>.<what>`: `greenhouse.job`, `lever.posting`, `lever.apply-page`, `ashby.job`, `workable.job`,
     * `workable.form`, `telegram.embed`, `telegram.page`, `bamboohr.detail`, `page.html`, `browser.html` (the page
     * after its scripts ran).
     */
    kind: string
    url: string
    format: 'json' | 'html'
    body: string
    /** True when the body was cut at `RAW_DOCUMENT_MAX` characters. */
    truncated: boolean
}

/** A page that gives less text than this is not a vacancy: a cookie wall, a login page, an empty shell. */
export const MIN_TEXT_LENGTH = 200

/**
 * A document is kept up to this many characters: as much as a read may bring,
 * so an apply form at the end of a large page is not cut off.
 */
export const RAW_DOCUMENT_MAX = FETCH_MAX_BYTES

export function rawDocument(kind: string, url: string, format: RawDocument['format'], body: string): RawDocument {
    return {
        kind,
        url,
        format,
        body: body.slice(0, RAW_DOCUMENT_MAX),
        truncated: body.length > RAW_DOCUMENT_MAX,
    }
}

export type ReadLink = {
    reader: Reader
    /** The vacancy as plain text; empty when the source gave none. */
    text: string
    documents: RawDocument[]
}

const optionalText = z.string().nullish()

const parse = <T>(schema: z.ZodType<T>, data: unknown): T => {
    const result = schema.safeParse(data)
    if (!result.success) throw new FetchError('bad_response', false)
    return result.data
}

// Greenhouse: GET boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true

const greenhouseJobSchema = z.looseObject({
    title: optionalText,
    company_name: optionalText,
    location: z
        .looseObject({
            name: optionalText,
        })
        .nullish(),
    /** HTML with its markup escaped once more: `&lt;p&gt;`. */
    content: optionalText,
})

export function greenhouseText(data: unknown): string {
    const job = parse(greenhouseJobSchema, data)
    return postingText({
        title: job.title ?? '',
        company: job.company_name ?? '',
        location: job.location?.name ?? '',
        description: htmlToText(decodeEntities(job.content ?? '')),
    })
}

/** The Greenhouse board a company's careers page embeds, for a `gh_jid` link. */
export function greenhouseBoardOf(html: string): string | undefined {
    const byParam = /greenhouse\.io\/embed\/[a-z_/]+\?(?:[^"'\s<>]*?&(?:amp;)?)?for=([A-Za-z0-9_-]+)/i.exec(html)?.[1]
    if (byParam) return byParam
    const byPath = /(?:job-)?boards(?:-api)?\.greenhouse\.io\/(?:v1\/boards\/)?([A-Za-z0-9_-]+)/gi
    for (const match of html.matchAll(byPath)) if (match[1] && match[1].toLowerCase() !== 'embed') return match[1]
    return undefined
}

// Lever: GET api.lever.co/v0/postings/<company>/<id>

const leverPostingSchema = z.looseObject({
    text: optionalText,
    categories: z
        .looseObject({
            location: optionalText,
            commitment: optionalText,
            team: optionalText,
        })
        .nullish(),
    description: optionalText,
    descriptionPlain: optionalText,
    lists: z
        .array(
            z.looseObject({
                text: optionalText,
                content: optionalText,
            }),
        )
        .nullish(),
    additional: optionalText,
    additionalPlain: optionalText,
})

export function leverText(data: unknown, company: string): string {
    const posting = parse(leverPostingSchema, data)
    const parts = [
        posting.descriptionPlain?.trim() || htmlToText(posting.description ?? ''),
        ...(posting.lists ?? []).map(list =>
            [
                list.text?.trim() ?? '',
                htmlToText(`<ul>${list.content ?? ''}</ul>`),
            ]
                .filter(Boolean)
                .join('\n'),
        ),
        posting.additionalPlain?.trim() || htmlToText(posting.additional ?? ''),
    ].filter(Boolean)
    return postingText({
        title: posting.text ?? '',
        company,
        location: [
            posting.categories?.location,
            posting.categories?.commitment,
        ]
            .filter(Boolean)
            .join(', '),
        description: parts.join('\n\n'),
    })
}

// Ashby: GET api.ashbyhq.com/posting-api/job-board/<org>?includeCompensation=true

const ashbyJobSchema = z.looseObject({
    id: z.string(),
    title: optionalText,
    location: optionalText,
    employmentType: optionalText,
    descriptionPlain: optionalText,
    descriptionHtml: optionalText,
    compensation: z
        .looseObject({
            compensationTierSummary: optionalText,
        })
        .nullish(),
})

const ashbyBoardSchema = z.looseObject({
    jobs: z.array(ashbyJobSchema),
})

const ashbyText = (
    job: {
        title?: string | null
        location?: string | null
        employmentType?: string | null
        workplaceType?: string | null
        descriptionPlain?: string | null
        descriptionHtml?: string | null
        pay?: string | null
    },
    company: string,
) => {
    const description = job.descriptionPlain?.trim() || htmlToText(job.descriptionHtml ?? '')
    const pay = job.pay?.trim()
    return postingText({
        title: job.title ?? '',
        company,
        location: [
            job.location,
            job.workplaceType && job.workplaceType !== job.location ? job.workplaceType : undefined,
            job.employmentType,
        ]
            .filter(Boolean)
            .join(', '),
        description: pay ? `${description}\n\nCompensation: ${pay}` : description,
    })
}

/** The job of the board with this id: its text and the job itself (the board lists every opening of the company). */
export function ashbyJob(
    data: unknown,
    org: string,
    jobId: string,
): {
    text: string
    job: unknown
} {
    const board = parse(ashbyBoardSchema, data)
    const job = board.jobs.find(item => item.id.toLowerCase() === jobId.toLowerCase())
    if (!job) throw new FetchError('not_found', false)
    return {
        text: ashbyText(
            {
                ...job,
                pay: job.compensation?.compensationTierSummary,
            },
            org,
        ),
        job,
    }
}

// Ashby, a job not on the board (unlisted): GET jobs.ashbyhq.com/<org>/<id>, the job in `window.__appData`

const ashbyAppDataSchema = z.looseObject({
    organization: z
        .looseObject({
            name: optionalText,
        })
        .nullish(),
    posting: z
        .looseObject({
            id: z.string(),
            title: optionalText,
            locationName: optionalText,
            workplaceType: optionalText,
            employmentType: optionalText,
            descriptionHtml: optionalText,
            compensationTierSummary: optionalText,
        })
        .nullish(),
})

/** The JSON object that starts at `start` (a `{`), or undefined when it does not end. */
function jsonObjectAt(text: string, start: number): string | undefined {
    let depth = 0
    let inString = false
    for (let index = start; index < text.length; index++) {
        const char = text[index]
        if (inString) {
            if (char === '\\') index++
            else if (char === '"') inString = false
            continue
        }
        if (char === '"') inString = true
        else if (char === '{') depth++
        else if (char === '}') {
            depth--
            if (depth === 0) return text.slice(start, index + 1)
        }
    }
    return undefined
}

/** The data a page assigns to `window.<name> = {...}`, or undefined. */
export function windowData(html: string, name: string): unknown {
    const match = new RegExp(`window\\.${name}\\s*=\\s*\\{`).exec(html)
    if (!match) return undefined
    const json = jsonObjectAt(html, match.index + match[0].length - 1)
    if (!json) return undefined
    try {
        return JSON.parse(json)
    } catch {
        return undefined
    }
}

/**
 * The job of an Ashby job page: its text and the job itself. A page without
 * the app data is `bad_response`; a page whose data has no such job is `gone`.
 */
export function ashbyPageJob(
    html: string,
    org: string,
    jobId: string,
): {
    text: string
    job: unknown
} {
    const data = windowData(html, '__appData')
    if (data === undefined) throw new FetchError('bad_response', false)
    const app = parse(ashbyAppDataSchema, data)
    const job = app.posting
    if (!job || job.id.toLowerCase() !== jobId.toLowerCase()) throw new FetchError('gone', false)
    return {
        text: ashbyText(
            {
                title: job.title,
                location: job.locationName,
                workplaceType: job.workplaceType,
                employmentType: job.employmentType,
                descriptionHtml: job.descriptionHtml,
                pay: job.compensationTierSummary,
            },
            app.organization?.name?.trim() || org,
        ),
        job,
    }
}

// Workable: GET apply.workable.com/api/v2/accounts/<account>/jobs/<shortcode>

const workableJobSchema = z.looseObject({
    title: optionalText,
    location: z
        .looseObject({
            city: optionalText,
            region: optionalText,
            country: optionalText,
        })
        .nullish(),
    workplace: optionalText,
    description: optionalText,
    requirements: optionalText,
    benefits: optionalText,
})

export function workableText(data: unknown, account: string): string {
    const job = parse(workableJobSchema, data)
    const sections = [
        htmlToText(job.description ?? ''),
        job.requirements ? `Requirements\n${htmlToText(job.requirements)}` : '',
        job.benefits ? `Benefits\n${htmlToText(job.benefits)}` : '',
    ].filter(Boolean)
    return postingText({
        title: job.title ?? '',
        company: account,
        location: [
            job.location?.city,
            job.location?.region,
            job.location?.country,
            job.workplace,
        ]
            .filter(Boolean)
            .join(', '),
        description: sections.join('\n\n'),
    })
}

// Telegram: GET t.me/<channel>/<post>?embed=1&mode=tme, the post in `.tgme_widget_message_text`

/** The inside of the first `<div>` whose class list has `className`, nested divs included. */
function divByClass(html: string, className: string): string | undefined {
    const open = new RegExp(`<div\\b[^>]*\\bclass\\s*=\\s*"(?:[^"]*\\s)?${className}(?:\\s[^"]*)?"[^>]*>`, 'i').exec(
        html,
    )
    if (!open) return undefined
    const start = open.index + open[0].length
    const tags = /<(\/?)div\b[^>]*>/gi
    tags.lastIndex = start
    let depth = 1
    for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
        depth += tag[1] ? -1 : 1
        if (depth === 0) return html.slice(start, tag.index)
    }
    return undefined
}

/** The content of a `<meta property="…">` (or `name`) tag, decoded. */
function metaContent(html: string, property: string): string | undefined {
    for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
        const key = /\b(?:property|name)\s*=\s*"([^"]*)"/i.exec(tag)?.[1]
        if (key?.toLowerCase() !== property) continue
        const content = /\bcontent\s*=\s*"([^"]*)"/i.exec(tag)?.[1]
        return content === undefined ? undefined : decodeEntities(content)
    }
    return undefined
}

/** The channel and the text of a post in Telegram's embed view; an empty text when the view has none. */
export function telegramEmbedText(html: string, channel: string): string {
    const body = divByClass(html, 'tgme_widget_message_text')
    const text = body === undefined ? '' : htmlToText(body)
    if (!text) return ''
    const author = divByClass(html, 'tgme_widget_message_author')
    return postingText({
        company: (author === undefined ? '' : htmlToText(author)) || channel,
        description: text,
    })
}

/** Whether the embed view says the post does not exist (deleted, or never was). */
export function telegramPostMissing(html: string): boolean {
    const error = divByClass(html, 'tgme_widget_message_error')
    return error !== undefined && /not found/i.test(htmlToText(error))
}

/** The text of a post from the `og:description` of its plain page. */
export function telegramPageText(html: string, channel: string): string {
    const description = metaContent(html, 'og:description')?.trim() ?? ''
    if (!description) return ''
    return postingText({
        company: metaContent(html, 'og:title')?.trim() || channel,
        description: description.replace(/\r\n?/g, '\n'),
    })
}

// BambooHR: GET <company>.bamboohr.com/careers/<id>/detail

const bambooDetailSchema = z.looseObject({
    result: z.looseObject({
        jobOpening: z.looseObject({
            jobOpeningName: optionalText,
            jobOpeningStatus: optionalText,
            departmentLabel: optionalText,
            employmentStatusLabel: optionalText,
            location: z
                .looseObject({
                    city: optionalText,
                    state: optionalText,
                    addressCountry: optionalText,
                })
                .nullish(),
            description: optionalText,
            compensation: optionalText,
            minimumExperience: optionalText,
        }),
    }),
})

export function bambooText(data: unknown, company: string): string {
    const job = parse(bambooDetailSchema, data).result.jobOpening
    const description = htmlToText(job.description ?? '')
    const extra = [
        job.compensation?.trim() ? `Compensation: ${job.compensation.trim()}` : '',
        job.minimumExperience?.trim() ? `Experience: ${job.minimumExperience.trim()}` : '',
    ].filter(Boolean)
    return postingText({
        title: job.jobOpeningName ?? '',
        company,
        location: [
            job.location?.city,
            job.location?.state,
            job.location?.addressCountry,
            job.employmentStatusLabel,
        ]
            .filter(Boolean)
            .join(', '),
        description: [
            description,
            ...extra,
        ]
            .filter(Boolean)
            .join('\n\n'),
    })
}

// Any other page

/** A vacancy page as text: its JSON-LD `JobPosting` when it has one, else the readable text of its main content. */
export function pageVacancyText(html: string): string {
    const posting = jsonLdJobPosting(html)
    return posting ? postingText(posting) : pageText(html)
}
