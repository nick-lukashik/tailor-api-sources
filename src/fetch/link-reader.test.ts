import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
    ashbyBoard,
    ashbyJobPage,
    ashbyUnlistedJobId,
    bambooDetail,
    telegramEmbedPage,
    telegramEmptyEmbedPage,
    telegramMissingEmbedPage,
    telegramPlainPage,
} from '../../test/fixtures/vacancy-sites.js'
import type { PageBrowser, RenderedPage } from './browser.js'
import { FetchError } from './fetch-http.js'
import { HOST_CONCURRENCY } from './host-limiter.js'
import { LinkReader } from './link-reader.js'

type Reply = {
    status?: number
    contentType?: string
    body?: string
    delayMs?: number
}

/** The readers against a loopback stand-in of the boards, Telegram and the pages. */
describe('LinkReader', () => {
    let server: Server
    let base = ''
    const routes = new Map<string, Reply>()
    let active = 0
    let peak = 0
    let reader: LinkReader
    /** What the stand-in browser draws for a link; a link not here fails as Chromium would. */
    const drawn = new Map<string, RenderedPage | FetchError>()
    const rendered: string[] = []
    const browser = {
        enabled: true,
        render: async (url: string) => {
            rendered.push(url)
            const page = drawn.get(url) ?? new FetchError('browser_failed', false)
            if (page instanceof FetchError) throw page
            return page
        },
    } as unknown as PageBrowser

    beforeAll(async () => {
        server = createServer((req, res) => {
            const reply = routes.get(req.url ?? '/') ?? {
                status: 404,
                body: 'not found',
            }
            active++
            peak = Math.max(peak, active)
            setTimeout(() => {
                active--
                res.statusCode = reply.status ?? 200
                res.setHeader('content-type', reply.contentType ?? 'text/html; charset=utf-8')
                res.end(reply.body ?? '')
            }, reply.delayMs ?? 0)
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('no address')
        base = `http://127.0.0.1:${address.port}`
        reader = new LinkReader(
            {
                allowPrivate: true,
                greenhouseUrl: `${base}/greenhouse`,
                leverApiUrl: `${base}/lever-api`,
                leverJobsUrl: `${base}/lever-jobs`,
                ashbyUrl: `${base}/ashby`,
                ashbyJobsUrl: `${base}/ashby-jobs`,
                workableUrl: `${base}/workable`,
                telegramUrl: `${base}/telegram`,
                bamboohrUrl: `${base}/bamboohr/{company}`,
            },
            browser,
        )
    })
    afterAll(async () => {
        server.closeAllConnections()
        await new Promise<void>(resolve => server.close(() => resolve()))
    })
    beforeEach(() => {
        routes.clear()
        drawn.clear()
        rendered.length = 0
        peak = 0
    })

    const json = (body: unknown): Reply => ({
        contentType: 'application/json',
        body: JSON.stringify(body),
    })
    const codeOf = (url: string) =>
        reader.read(url).then(
            () => 'ok',
            (error: unknown) => (error instanceof FetchError ? error.code : 'other'),
        )

    it('reads a Telegram post from its embed view', async () => {
        routes.set('/telegram/examplejobs/42?embed=1&mode=tme', {
            body: telegramEmbedPage,
        })
        const read = await reader.read('https://t.me/s/examplejobs/42')
        expect(read.reader).toBe('telegram')
        expect(read.text).toContain('Senior Node.js Engineer at Example Labs!')
        expect(read.documents.map(document => document.kind)).toEqual([
            'telegram.embed',
        ])
    })

    it('falls back to the plain page of a post without text, and a missing post is gone', async () => {
        routes.set('/telegram/examplejobs/43?embed=1&mode=tme', {
            body: telegramEmptyEmbedPage,
        })
        routes.set('/telegram/examplejobs/43', {
            body: telegramPlainPage,
        })
        routes.set('/telegram/examplejobs/44?embed=1&mode=tme', {
            body: telegramMissingEmbedPage,
        })
        const read = await reader.read('https://t.me/examplejobs/43')
        expect(read.text).toContain('Backend Engineer at Example Labs & friends')
        expect(read.documents.map(document => document.kind)).toEqual([
            'telegram.embed',
            'telegram.page',
        ])
        expect(await codeOf('https://t.me/examplejobs/44')).toBe('gone')
    })

    it('reads an Ashby job that is not on the board from its page; a removed one is gone', async () => {
        routes.set('/ashby/posting-api/job-board/examplelabs?includeCompensation=true', json(ashbyBoard))
        routes.set(`/ashby-jobs/examplelabs/${ashbyUnlistedJobId}`, {
            body: ashbyJobPage,
        })
        const read = await reader.read(`https://jobs.ashbyhq.com/examplelabs/${ashbyUnlistedJobId}/application`)
        expect(read.reader).toBe('ashby')
        expect(read.text.startsWith('Platform Engineer\nExample Labs')).toBe(true)
        expect(read.documents).toMatchObject([
            {
                kind: 'ashby.job',
                format: 'json',
                url: `${base}/ashby-jobs/examplelabs/${ashbyUnlistedJobId}`,
            },
        ])
        expect(await codeOf('https://jobs.ashbyhq.com/examplelabs/00000000-0000-4000-8000-00000000dead')).toBe('gone')
        const [listed] = ashbyBoard.jobs
        expect((await reader.read(`https://jobs.ashbyhq.com/examplelabs/${listed?.id}`)).documents[0]?.url).toBe(
            `${base}/ashby/posting-api/job-board/examplelabs?includeCompensation=true`,
        )
    })

    it('reads a BambooHR posting from its detail JSON', async () => {
        routes.set('/bamboohr/examplelabs/careers/64/detail', json(bambooDetail))
        const read = await reader.read('https://examplelabs.bamboohr.com/careers/64')
        expect(read.reader).toBe('bamboohr')
        expect(read.text.startsWith('Senior Frontend Developer\nexamplelabs')).toBe(true)
        expect(read.documents.map(document => document.kind)).toEqual([
            'bamboohr.detail',
        ])
    })

    it('calls a final 404 or 410 gone, and keeps other failures as they are', async () => {
        routes.set('/closed', {
            status: 410,
        })
        routes.set('/blocked', {
            status: 403,
        })
        expect(await codeOf(`${base}/removed`)).toBe('gone')
        expect(await codeOf(`${base}/closed`)).toBe('gone')
        expect(await codeOf(`${base}/blocked`)).toBe('http_403')
        expect(await codeOf('https://examplelabs.bamboohr.com/careers/65')).toBe('gone')
    })

    it(`sends at most ${HOST_CONCURRENCY} requests to one host at a time`, async () => {
        const page = `<html><body><main>${'A vacancy of Example Labs. '.repeat(20)}</main></body></html>`
        for (let index = 0; index < 6; index++)
            routes.set(`/slow/${index}`, {
                body: page,
                delayMs: 40,
            })
        const reads = await Promise.all(
            Array.from(
                {
                    length: 6,
                },
                (_, index) => reader.read(`${base}/slow/${index}`),
            ),
        )
        expect(reads.every(read => read.reader === 'page')).toBe(true)
        expect(peak).toBe(HOST_CONCURRENCY)
    })

    const vacancyHtml = (text: string) =>
        `<html><body><main><h1>Backend Engineer</h1><p>${text}</p></main></body></html>`

    it('draws a page whose plain read gives too little, and takes the longer text', async () => {
        routes.set('/app-shell', {
            body: '<html><body><div id="root"></div></body></html>',
        })
        drawn.set(`${base}/app-shell`, {
            url: `${base}/app-shell`,
            html: vacancyHtml('Example Labs builds tools for remote teams. '.repeat(10)),
        })
        const read = await reader.read(`${base}/app-shell`)
        expect(read.reader).toBe('browser')
        expect(read.text).toContain('Example Labs builds tools for remote teams.')
        expect(read.documents).toMatchObject([
            {
                kind: 'browser.html',
                format: 'html',
            },
        ])
    })

    it('keeps the plain read when the browser fails or gives no more', async () => {
        routes.set('/short', {
            body: vacancyHtml('Short.'),
        })
        const read = await reader.read(`${base}/short`)
        expect(read.reader).toBe('page')
        expect(rendered).toEqual([
            `${base}/short`,
        ])
    })

    it('draws a page that refuses the plain read; a refusal of both stays', async () => {
        routes.set('/forbidden', {
            status: 403,
        })
        routes.set('/forbidden-too', {
            status: 403,
        })
        drawn.set(`${base}/forbidden`, {
            url: `${base}/forbidden`,
            html: vacancyHtml('Example Labs hires a backend engineer. '.repeat(10)),
        })
        drawn.set(`${base}/forbidden-too`, new FetchError('http_403', false))
        expect((await reader.read(`${base}/forbidden`)).reader).toBe('browser')
        expect(await codeOf(`${base}/forbidden-too`)).toBe('http_403')
    })

    it('calls a page the browser finds closed gone, and never draws a board API or a 429', async () => {
        routes.set('/empty', {
            body: '<html><body></body></html>',
        })
        drawn.set(`${base}/empty`, new FetchError('gone', false))
        routes.set('/busy', {
            status: 429,
        })
        expect(await codeOf(`${base}/empty`)).toBe('gone')
        expect(await codeOf(`${base}/busy`)).toBe('http_429')
        routes.set('/bamboohr/examplelabs/careers/66/detail', {
            status: 403,
        })
        expect(await codeOf('https://examplelabs.bamboohr.com/careers/66')).toBe('http_403')
        expect(rendered).toEqual([
            `${base}/empty`,
        ])
    })
})
