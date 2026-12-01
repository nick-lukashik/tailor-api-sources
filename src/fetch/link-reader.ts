import { Inject, Injectable, Logger } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { fetchConfig } from '../config/config.js'
import { PageBrowser } from './browser.js'
import { FetchError, type FetchedResponse, type FetchGuard, jsonOf, publicOnly, safeFetch } from './fetch-http.js'
import { type FetchRoute, routeVacancyUrl } from './fetch-routes.js'
import { HostLimiter } from './host-limiter.js'
import {
    ashbyJob,
    ashbyPageJob,
    bambooText,
    greenhouseBoardOf,
    greenhouseText,
    leverText,
    MIN_TEXT_LENGTH,
    pageVacancyText,
    type RawDocument,
    type ReadLink,
    rawDocument,
    telegramEmbedText,
    telegramPageText,
    telegramPostMissing,
    workableText,
} from './readers.js'

const isPage = (response: FetchedResponse) =>
    /html|xml|text\/plain/.test(response.contentType) || response.contentType === ''

const path = (...parts: string[]) => parts.map(encodeURIComponent).join('/')

const hostOf = (url: string) => {
    try {
        return new URL(url).hostname
    } catch {
        return ''
    }
}

/** A final 404 or 410: the vacancy is closed or removed. */
const isGone = (error: unknown) =>
    error instanceof FetchError && (error.code === 'http_404' || error.code === 'http_410' || error.code === 'gone')

/** Links that are pages, not a board's API: the browser may draw them when the plain read gives nothing. */
const drawable = (route: FetchRoute) => route.kind === 'page' || route.kind === 'greenhouse-embed'

/** A refusal a browser may not get: 401, 403 and the like, not a closed page (404, 410) or "slow down" (429). */
const refused = (error: unknown) =>
    error instanceof FetchError
    && /^http_4\d\d$/.test(error.code)
    && ![
        'http_404',
        'http_410',
        'http_429',
    ].includes(error.code)

/**
 * Reads a vacancy link: the public API of its job board when the link is one
 * (Greenhouse, Lever, Ashby, Workable, BambooHR), the embed view of a Telegram
 * post, else the page itself. Every request goes through `safeFetch` (public
 * addresses only, 15 s, 5 MB, 5 redirects), at most `HOST_CONCURRENCY` at a
 * time to one host. What was received is returned next to the text. An extra
 * document that cannot be read (the apply page of Lever, the form of Workable)
 * is left out. A final 404 or 410 is `gone`. A page (not a board's API) that
 * gives less than `MIN_TEXT_LENGTH` of text or refuses with a 4xx is drawn
 * once more by the browser (`PageBrowser`), and its text is taken when it is
 * longer; when the browser fails too, the plain read's result stands.
 */
@Injectable()
export class LinkReader {
    private readonly guard: FetchGuard
    private readonly limiter = new HostLimiter()
    private readonly logger = new Logger(LinkReader.name)

    constructor(
        @Inject(fetchConfig.KEY) private readonly config: ConfigType<typeof fetchConfig>,
        private readonly browser: PageBrowser,
    ) {
        this.guard = config.allowPrivate
            ? {
                  ...publicOnly,
                  isAllowed: () => true,
              }
            : publicOnly
    }

    async read(url: string, signal?: AbortSignal): Promise<ReadLink> {
        const route = routeVacancyUrl(url)
        try {
            const read = await this.byRoute(url, route, signal)
            if (!drawable(route) || read.text.length >= MIN_TEXT_LENGTH) return read
            const drawn = await this.drawn(url, route, signal)
            return drawn && drawn.text.length > read.text.length ? drawn : read
        } catch (error) {
            if (isGone(error)) throw new FetchError('gone', false)
            if (drawable(route) && refused(error)) {
                const drawn = await this.drawn(url, route, signal)
                if (drawn?.text) return drawn
            }
            throw error
        }
    }

    /**
     * The page as the browser draws it: a Greenhouse board found in the drawn
     * page is read through its API, else the page's text. Undefined when the
     * browser could not draw it; a page it finds closed is `gone`.
     */
    private async drawn(url: string, route: FetchRoute, signal?: AbortSignal): Promise<ReadLink | undefined> {
        if (!this.browser.enabled) return undefined
        try {
            const page = await this.browser.render(url, signal)
            const board = route.kind === 'greenhouse-embed' ? greenhouseBoardOf(page.html) : undefined
            if (board && route.kind === 'greenhouse-embed') return await this.greenhouse(board, route.jobId, signal)
            return {
                reader: 'browser',
                text: pageVacancyText(page.html),
                documents: [
                    rawDocument('browser.html', page.url, 'html', page.html),
                ],
            }
        } catch (error) {
            if (isGone(error)) throw new FetchError('gone', false)
            if (!(error instanceof FetchError)) throw error
            this.logger.warn(
                {
                    host: hostOf(url),
                    code: error.code,
                },
                'Browser could not draw the page',
            )
            return undefined
        }
    }

    private async byRoute(url: string, route: FetchRoute, signal?: AbortSignal): Promise<ReadLink> {
        switch (route.kind) {
            case 'greenhouse':
                return this.greenhouse(route.board, route.jobId, signal)
            case 'greenhouse-embed': {
                const page = await this.page(url, signal)
                const board = greenhouseBoardOf(page.body)
                return board ? this.greenhouse(board, route.jobId, signal) : this.fromPage(page)
            }
            case 'lever': {
                const api = `${this.config.leverApiUrl}/v0/postings/${path(route.company, route.postingId)}`
                const posting = await this.json(api, signal)
                const applyUrl = `${this.config.leverJobsUrl}/${path(route.company, route.postingId)}/apply`
                const applyPage = await this.optional(async () =>
                    rawDocument('lever.apply-page', applyUrl, 'html', (await this.page(applyUrl, signal)).body),
                )
                return {
                    reader: 'lever',
                    text: leverText(posting.data, route.company),
                    documents: [
                        rawDocument('lever.posting', api, 'json', posting.body),
                        ...applyPage,
                    ],
                }
            }
            case 'ashby':
                return this.ashby(route.org, route.jobId, signal)
            case 'workable': {
                const api = `${this.config.workableUrl}/api/v2/accounts/${path(route.account)}/jobs/${path(route.shortcode)}`
                const job = await this.json(api, signal)
                const form = await this.optional(async () =>
                    rawDocument('workable.form', `${api}/form`, 'json', (await this.json(`${api}/form`, signal)).body),
                )
                return {
                    reader: 'workable',
                    text: workableText(job.data, route.account),
                    documents: [
                        rawDocument('workable.job', api, 'json', job.body),
                        ...form,
                    ],
                }
            }
            case 'telegram':
                return this.telegram(route.channel, route.post, signal)
            case 'bamboohr': {
                const api = `${this.config.bamboohrUrl.replace('{company}', route.company)}/careers/${path(route.jobId)}/detail`
                const detail = await this.json(api, signal)
                return {
                    reader: 'bamboohr',
                    text: bambooText(detail.data, route.company),
                    documents: [
                        rawDocument('bamboohr.detail', api, 'json', detail.body),
                    ],
                }
            }
            case 'page':
                return this.fromPage(await this.page(url, signal))
        }
    }

    /** The job on the public board; one that is not there (unlisted) from its page. */
    private async ashby(org: string, jobId: string, signal?: AbortSignal): Promise<ReadLink> {
        const api = `${this.config.ashbyUrl}/posting-api/job-board/${path(org)}?includeCompensation=true`
        let found: ReturnType<typeof ashbyJob> | undefined
        try {
            found = ashbyJob((await this.json(api, signal)).data, org, jobId)
        } catch (error) {
            if (!(error instanceof FetchError && (error.code === 'not_found' || error.code === 'http_404'))) throw error
        }
        if (found)
            return {
                reader: 'ashby',
                text: found.text,
                documents: [
                    rawDocument('ashby.job', api, 'json', JSON.stringify(found.job)),
                ],
            }
        const pageUrl = `${this.config.ashbyJobsUrl}/${path(org, jobId)}`
        const page = await this.page(pageUrl, signal)
        const { text, job } = ashbyPageJob(page.body, org, jobId)
        return {
            reader: 'ashby',
            text,
            documents: [
                rawDocument('ashby.job', pageUrl, 'json', JSON.stringify(job)),
            ],
        }
    }

    /** The post from the embed view; when that has no text, the `og:description` of the plain page. */
    private async telegram(channel: string, post: string, signal?: AbortSignal): Promise<ReadLink> {
        const postUrl = `${this.config.telegramUrl}/${path(channel, post)}`
        const embedUrl = `${postUrl}?embed=1&mode=tme`
        const embed = await this.page(embedUrl, signal)
        if (telegramPostMissing(embed.body)) throw new FetchError('gone', false)
        const documents = [
            rawDocument('telegram.embed', embedUrl, 'html', embed.body),
        ]
        const text = telegramEmbedText(embed.body, channel)
        if (text)
            return {
                reader: 'telegram',
                text,
                documents,
            }
        const plain = await this.optional(async () =>
            rawDocument('telegram.page', postUrl, 'html', (await this.page(postUrl, signal)).body),
        )
        return {
            reader: 'telegram',
            text: plain[0] ? telegramPageText(plain[0].body, channel) : '',
            documents: [
                ...documents,
                ...plain,
            ],
        }
    }

    private fromPage(page: FetchedResponse): ReadLink {
        return {
            reader: 'page',
            text: pageVacancyText(page.body),
            documents: [
                rawDocument('page.html', page.url, 'html', page.body),
            ],
        }
    }

    private async greenhouse(board: string, jobId: string, signal?: AbortSignal): Promise<ReadLink> {
        const api = `${this.config.greenhouseUrl}/v1/boards/${path(board, 'jobs', jobId)}?questions=true`
        const job = await this.json(api, signal)
        return {
            reader: 'greenhouse',
            text: greenhouseText(job.data),
            documents: [
                rawDocument('greenhouse.job', api, 'json', job.body),
            ],
        }
    }

    private async json(url: string, signal?: AbortSignal) {
        const response = await this.fetch(url, 'json', signal)
        return {
            body: response.body,
            data: jsonOf(response),
        }
    }

    private fetch(url: string, accept: 'json' | 'html', signal?: AbortSignal) {
        return this.limiter.run(
            hostOf(url),
            () =>
                safeFetch(
                    url,
                    {
                        accept,
                        signal,
                    },
                    this.guard,
                ),
            signal,
        )
    }

    private async page(url: string, signal?: AbortSignal) {
        const response = await this.fetch(url, 'html', signal)
        if (!isPage(response)) throw new FetchError('unsupported_type', false)
        return response
    }

    private async optional(read: () => Promise<RawDocument>): Promise<RawDocument[]> {
        try {
            return [
                await read(),
            ]
        } catch (error) {
            if (error instanceof FetchError) return []
            throw error
        }
    }
}
