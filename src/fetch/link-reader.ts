import { Inject, Injectable } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { fetchConfig } from '../config/config.js'
import { FetchError, type FetchedResponse, type FetchGuard, jsonOf, publicOnly, safeFetch } from './fetch-http.js'
import { routeVacancyUrl } from './fetch-routes.js'
import {
    ashbyJob,
    greenhouseBoardOf,
    greenhouseText,
    leverText,
    pageVacancyText,
    type RawDocument,
    type ReadLink,
    rawDocument,
    workableText,
} from './readers.js'

const isPage = (response: FetchedResponse) =>
    /html|xml|text\/plain/.test(response.contentType) || response.contentType === ''

const path = (...parts: string[]) => parts.map(encodeURIComponent).join('/')

/**
 * Reads a vacancy link: the public API of its job board when the link is one
 * (Greenhouse, Lever, Ashby, Workable), else the page itself. Every request
 * goes through `safeFetch` (public addresses only, 15 s, 5 MB, 5 redirects).
 * What was received is returned next to the text. An extra document that
 * cannot be read (the apply page of Lever, the form of Workable) is left out.
 */
@Injectable()
export class LinkReader {
    private readonly guard: FetchGuard

    constructor(@Inject(fetchConfig.KEY) private readonly config: ConfigType<typeof fetchConfig>) {
        this.guard = config.allowPrivate
            ? {
                  ...publicOnly,
                  isAllowed: () => true,
              }
            : publicOnly
    }

    async read(url: string, signal?: AbortSignal): Promise<ReadLink> {
        const route = routeVacancyUrl(url)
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
            case 'ashby': {
                const api = `${this.config.ashbyUrl}/posting-api/job-board/${path(route.org)}?includeCompensation=true`
                const board = await this.json(api, signal)
                const { text, job } = ashbyJob(board.data, route.org, route.jobId)
                return {
                    reader: 'ashby',
                    text,
                    documents: [
                        rawDocument('ashby.job', api, 'json', JSON.stringify(job)),
                    ],
                }
            }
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
            case 'page':
                return this.fromPage(await this.page(url, signal))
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
        const response = await safeFetch(
            url,
            {
                accept: 'json',
                signal,
            },
            this.guard,
        )
        return {
            body: response.body,
            data: jsonOf(response),
        }
    }

    private async page(url: string, signal?: AbortSignal) {
        const response = await safeFetch(
            url,
            {
                accept: 'html',
                signal,
            },
            this.guard,
        )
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
