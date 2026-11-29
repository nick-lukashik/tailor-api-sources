import { z } from 'zod'
import { FETCH_MAX_BYTES, FetchError } from './fetch-http.js'
import { decodeEntities, htmlToText, jsonLdJobPosting, pageText, postingText } from './html.js'

/** Which reader took a link: the public API of a job board, or the page itself. */
export const readers = [
    'greenhouse',
    'lever',
    'ashby',
    'workable',
    'page',
] as const
export type Reader = (typeof readers)[number]

/**
 * What the reader received, kept as is next to the text made from it: the
 * parser reads the apply form out of these, and a better reader can be run
 * over them later without asking the board again.
 */
export type RawDocument = {
    /** `<reader>.<what>`: `greenhouse.job`, `lever.posting`, `lever.apply-page`, `ashby.job`, `workable.job`, `workable.form`, `page.html`. */
    kind: string
    url: string
    format: 'json' | 'html'
    body: string
    /** True when the body was cut at `RAW_DOCUMENT_MAX` characters. */
    truncated: boolean
}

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
    const description = job.descriptionPlain?.trim() || htmlToText(job.descriptionHtml ?? '')
    const pay = job.compensation?.compensationTierSummary?.trim()
    return {
        text: postingText({
            title: job.title ?? '',
            company: org,
            location: [
                job.location,
                job.employmentType,
            ]
                .filter(Boolean)
                .join(', '),
            description: pay ? `${description}\n\nCompensation: ${pay}` : description,
        }),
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

// Any other page

/** A vacancy page as text: its JSON-LD `JobPosting` when it has one, else the readable text of its main content. */
export function pageVacancyText(html: string): string {
    const posting = jsonLdJobPosting(html)
    return posting ? postingText(posting) : pageText(html)
}
