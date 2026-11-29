import { sql } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PG_BOSS } from '../src/common/jobs/jobs.module.js'
import { FETCH_QUEUE, THROTTLED_ATTEMPTS } from '../src/sources/fetch.job.js'
import { greenhouseJob, leverApplyPage, leverPosting, telegramEmbedPage } from './fixtures/vacancy-sites.js'
import { eventually, OWNER, startApp, type TestApp } from './harness.js'

const STRANGER = '019a5f00-0000-7000-8000-00000000b002'

const FILLER = 'We build payment systems in TypeScript and PostgreSQL. '.repeat(8).trim()

const POSTING = `Senior Backend Engineer\nAcme\nRemote, EU\n\n${FILLER}`

/** A careers page long enough to be a vacancy. */
const PAGE = `<!doctype html><html><body><nav>Jobs</nav><main><h1>Site Reliability Engineer</h1><p>${FILLER}</p></main></body></html>`

describe('intake of vacancies added by hand', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })
    beforeEach(() => {
        t.sites.reset()
    })

    const intake = async (items: unknown[]) => {
        const res = await (await t.as()).post('/api/v1/intake').send({
            items,
        })
        expect(res.status).toBe(201)
        return res.body as {
            run: {
                id: string
                items: number
            }
            items: {
                id: string
                state: string
                input: string
                revision: number
                position: number
            }[]
        }
    }
    const item = async (id: string) => (await (await t.as()).get(`/api/v1/raw/${id}`)).body
    const settled = (id: string) =>
        eventually(async () => {
            const body = await item(id)
            return body.state === 'queued' ? undefined : body
        })
    const eventOf = (rawId: string, revision = 1) =>
        t.events.next(
            event =>
                event.aggregateId === rawId
                && (
                    event.payload as {
                        revision: number
                    }
                ).revision === revision,
        )

    it('takes a pasted text at once: revision 1 and the event', async () => {
        const { run, items } = await intake([
            {
                text: `  ${POSTING}  `,
            },
        ])
        expect(run.items).toBe(1)
        expect(items).toMatchObject([
            {
                state: 'fetched',
                input: 'text',
                revision: 1,
                position: 0,
            },
        ])
        const rawId = items[0]?.id ?? ''
        const body = await item(rawId)
        expect(body).toMatchObject({
            text: POSTING,
            reader: 'text',
            url: null,
            addedBy: OWNER,
            documents: [],
        })
        const event = await eventOf(rawId)
        expect(event).toMatchObject({
            type: 'sources.raw.created.v1',
            producer: 'tailor-sources',
            payload: {
                rawId,
                revision: 1,
                sourceKind: 'manual',
                addedBy: OWNER,
                textSha256: body.textSha256,
            },
        })
    })

    it('reads a Greenhouse link through the board API and keeps what it received', async () => {
        t.sites.json('/greenhouse/v1/boards/acme/jobs/4012345?questions=true', {
            ...greenhouseJob,
            content: `${greenhouseJob.content}&lt;p&gt;${FILLER}&lt;/p&gt;`,
        })
        const { items } = await intake([
            {
                url: 'https://boards.greenhouse.io/acme/jobs/4012345?utm_source=x',
            },
        ])
        expect(items[0]).toMatchObject({
            state: 'queued',
            input: 'link',
            revision: 0,
        })
        const body = await settled(items[0]?.id ?? '')
        expect(body).toMatchObject({
            state: 'fetched',
            reader: 'greenhouse',
            revision: 1,
            urlKey: 'https://boards.greenhouse.io/acme/jobs/4012345',
        })
        expect(body.text).toContain(greenhouseJob.title)
        expect(body.documents).toMatchObject([
            {
                kind: 'greenhouse.job',
                format: 'json',
                truncated: false,
            },
        ])
        await eventOf(body.id)
        const full = await t.internal().get(`/api/v1/internal/raw/${body.id}`)
        expect(full.status).toBe(200)
        expect(full.body.sourceKind).toBe('manual')
        expect(JSON.parse(full.body.documents[0].body).title).toBe(greenhouseJob.title)
    })

    it('reads a Lever link with its apply page, and any other link as a page', async () => {
        const id = '5ac21346-8e0c-4494-8e7a-3eb92ff77902'
        t.sites.json(`/lever-api/v0/postings/acme/${id}`, {
            ...leverPosting,
            descriptionPlain: `${leverPosting.descriptionPlain} ${FILLER}`,
        })
        t.sites.html(`/lever-jobs/acme/${id}/apply`, leverApplyPage)
        t.sites.html('/careers/backend', PAGE)
        const { items } = await intake([
            {
                url: `https://jobs.lever.co/acme/${id}`,
            },
            {
                url: `${t.sites.url}/careers/backend`,
            },
        ])
        const lever = await settled(items[0]?.id ?? '')
        expect(lever.reader).toBe('lever')
        expect(lever.documents.map((document: { kind: string }) => document.kind)).toEqual([
            'lever.posting',
            'lever.apply-page',
        ])
        const page = await settled(items[1]?.id ?? '')
        expect(page).toMatchObject({
            reader: 'page',
            documents: [
                {
                    kind: 'page.html',
                    format: 'html',
                },
            ],
        })
    })

    it('leaves a link that cannot be read in needs_text, then takes the text of the person', async () => {
        t.sites.on('/blocked', {
            status: 403,
            contentType: 'text/html',
            body: '<html><body>Forbidden</body></html>',
        })
        t.sites.html('/empty', '<html><body><main>Loading…</main></body></html>')
        const { items } = await intake([
            {
                url: `${t.sites.url}/blocked`,
            },
            {
                url: `${t.sites.url}/empty`,
            },
        ])
        const blocked = await settled(items[0]?.id ?? '')
        expect(blocked).toMatchObject({
            state: 'needs_text',
            reason: 'http_403',
            revision: 0,
            text: '',
        })
        const empty = await settled(items[1]?.id ?? '')
        expect(empty).toMatchObject({
            state: 'needs_text',
            reason: 'too_short',
        })
        expect(empty.documents).toHaveLength(1)
        expect(t.events.seen().filter(event => event.aggregateId === blocked.id)).toEqual([])
        const waiting = await (await t.as()).get('/api/v1/raw?state=needs_text')
        expect(waiting.body.items.map((entry: { id: string }) => entry.id)).toEqual(
            expect.arrayContaining([
                blocked.id,
                empty.id,
            ]),
        )
        expect((await (await t.as(STRANGER)).get('/api/v1/raw?state=needs_text')).body.items).toEqual([])
        expect((await (await t.as()).get(`/api/v1/raw?state=needs_text&ids=${blocked.id}`)).status).toBe(400)

        const attached = await (await t.as()).post(`/api/v1/raw/${blocked.id}/text`).send({
            text: POSTING,
        })
        expect(attached.status).toBe(200)
        expect(attached.body).toMatchObject({
            state: 'fetched',
            reader: 'text',
            revision: 1,
            reason: null,
        })
        await eventOf(blocked.id)
        // The same text again changes nothing; another one is the next revision.
        const same = await (await t.as()).post(`/api/v1/raw/${blocked.id}/text`).send({
            text: POSTING,
        })
        expect(same.body.revision).toBe(1)
        const better = await (await t.as()).post(`/api/v1/raw/${blocked.id}/text`).send({
            text: `${POSTING} Go is a plus.`,
        })
        expect(better.body.revision).toBe(2)
        await eventOf(blocked.id, 2)
    })

    it('reads a link again on retry, and refuses a retry of an item that has a text', async () => {
        const { items } = await intake([
            {
                url: `${t.sites.url}/later`,
            },
            {
                text: POSTING,
            },
        ])
        const first = await settled(items[0]?.id ?? '')
        expect(first).toMatchObject({
            state: 'needs_text',
            reason: 'gone',
        })
        t.sites.html('/later', PAGE)
        const retried = await (await t.as()).post(`/api/v1/raw/${first.id}/retry`)
        expect(retried.status).toBe(200)
        expect(retried.body.state).toBe('queued')
        expect(await settled(first.id)).toMatchObject({
            state: 'fetched',
            reader: 'page',
            revision: 1,
        })
        const refused = await (await t.as()).post(`/api/v1/raw/${items[1]?.id}/retry`)
        expect(refused.status).toBe(409)
        expect(refused.body.code).toBe('CONFLICT')
    })

    it('reads a Telegram post from its embed view', async () => {
        t.sites.html('/telegram/examplejobs/42?embed=1&mode=tme', telegramEmbedPage)
        const { items } = await intake([
            {
                url: 'https://t.me/examplejobs/42',
            },
        ])
        expect(await settled(items[0]?.id ?? '')).toMatchObject({
            state: 'fetched',
            reader: 'telegram',
            revision: 1,
            documents: [
                {
                    kind: 'telegram.embed',
                },
            ],
        })
    })

    it('reads a link that answers 429 again later, and leaves it after the last attempt', async () => {
        t.sites.on('/limited', {
            status: 429,
            contentType: 'text/plain',
            headers: {
                'retry-after': '1',
            },
            body: 'slow down',
        })
        const { items } = await intake([
            {
                url: `${t.sites.url}/limited`,
            },
        ])
        const id = items[0]?.id ?? ''
        const later = await eventually(async () => {
            const result = await t.db.execute<{
                waitSeconds: number
            }>(
                sql`select extract(epoch from start_after - created_on)::float as "waitSeconds" from pgboss.job
                    where name = ${FETCH_QUEUE} and data->>'rawId' = ${id} and data->>'throttled' = '1'`,
            )
            return result.rows[0]
        })
        // 30 s ± 20 %: the site's 1 s is shorter than the backoff.
        expect(later.waitSeconds).toBeGreaterThan(20)
        expect(later.waitSeconds).toBeLessThan(40)
        expect((await item(id)).state).toBe('queued')

        // The last attempt: no more reads, the person is asked for the text.
        await t.db.execute(sql`delete from pgboss.job where name = ${FETCH_QUEUE} and data->>'rawId' = ${id}`)
        await t.app.get<PgBoss>(PG_BOSS).send(FETCH_QUEUE, {
            rawId: id,
            throttled: THROTTLED_ATTEMPTS - 1,
        })
        expect(await settled(id)).toMatchObject({
            state: 'needs_text',
            reason: 'http_429',
        })
        const requests = t.sites.requests.filter(path => path === '/limited')
        expect(requests).toHaveLength(2)
    })

    it('reads again the links that need a text, by reason, each item once', async () => {
        t.sites.html('/short', '<html><body><main>Loading…</main></body></html>')
        const { items } = await intake([
            {
                url: `${t.sites.url}/short`,
            },
            {
                url: `${t.sites.url}/removed`,
            },
        ])
        const short = await settled(items[0]?.id ?? '')
        const removed = await settled(items[1]?.id ?? '')
        expect(short.reason).toBe('too_short')
        expect(removed.reason).toBe('gone')
        t.sites.html('/short', PAGE)
        // Earlier tests of this file leave items too: the route reads every person's.
        const waiting = await t.db.execute<{
            count: number
        }>(sql`select count(*)::int as count from raw_items where state = 'needs_text' and reason = 'too_short'`)

        expect((await t.http().post('/api/v1/internal/raw/reread').send({})).status).toBe(401)
        expect(
            (
                await t.internal().post('/api/v1/internal/raw/reread').send({
                    limit: 0,
                })
            ).status,
        ).toBe(400)
        const first = await t
            .internal()
            .post('/api/v1/internal/raw/reread')
            .send({
                reasons: [
                    'too_short',
                ],
            })
        expect(first.status).toBe(200)
        expect(first.body).toEqual({
            queued: waiting.rows[0]?.count,
        })
        const again = await t
            .internal()
            .post('/api/v1/internal/raw/reread')
            .send({
                reasons: [
                    'too_short',
                ],
            })
        expect(again.body).toEqual({
            queued: 0,
        })
        expect(await settled(short.id)).toMatchObject({
            state: 'fetched',
            reader: 'page',
            revision: 1,
        })
        expect((await item(removed.id)).state).toBe('needs_text')

        // An item whose text the person gave is not read again.
        const attached = await (await t.as()).post(`/api/v1/raw/${removed.id}/text`).send({
            text: POSTING,
        })
        expect(attached.status).toBe(200)
        const others = await t.db.execute<{
            count: number
        }>(sql`select count(*)::int as count from raw_items where state = 'needs_text' and reason = 'gone'`)
        expect(
            (
                await t
                    .internal()
                    .post('/api/v1/internal/raw/reread')
                    .send({
                        reasons: [
                            'gone',
                        ],
                    })
            ).body,
        ).toEqual({
            queued: others.rows[0]?.count,
        })
        expect(await item(removed.id)).toMatchObject({
            state: 'fetched',
            reader: 'text',
            revision: 1,
        })
    })

    it('validates the intake: an empty entry, an unknown field, a link that is not http', async () => {
        const send = async (items: unknown[]) =>
            (await t.as()).post('/api/v1/intake').send({
                items,
            })
        for (const items of [
            [],
            [
                {},
            ],
            [
                {
                    text: '   ',
                },
            ],
            [
                {
                    url: 'ftp://example.com/x',
                },
            ],
            [
                {
                    text: 'x',
                    title: 'y',
                },
            ],
        ]) {
            const res = await send(items)
            expect(res.status).toBe(400)
            expect(res.body.code).toBe('VALIDATION_FAILED')
        }
    })

    it('shows a run and its items to their owner only', async () => {
        const { run, items } = await intake([
            {
                text: POSTING,
            },
            {
                text: `${POSTING} Second.`,
            },
        ])
        const mine = await (await t.as()).get(`/api/v1/runs/${run.id}`)
        expect(mine.status).toBe(200)
        expect(mine.body.items.map((entry: { id: string }) => entry.id)).toEqual(items.map(entry => entry.id))
        const list = await (await t.as()).get('/api/v1/runs')
        expect(list.body.items[0].id).toBe(run.id)
        const byIds = await (await t.as()).get(`/api/v1/raw?ids=${items.map(entry => entry.id).join(',')}`)
        expect(byIds.body.items).toHaveLength(2)

        const stranger = await t.as(STRANGER)
        expect((await stranger.get(`/api/v1/runs/${run.id}`)).status).toBe(404)
        expect((await stranger.get(`/api/v1/raw/${items[0]?.id}`)).status).toBe(404)
        expect((await stranger.get(`/api/v1/raw?ids=${items[0]?.id}`)).body.items).toEqual([])
        expect(
            (
                await stranger.post(`/api/v1/raw/${items[0]?.id}/text`).send({
                    text: 'x',
                })
            ).status,
        ).toBe(404)
        const sources = await (await t.as()).get('/api/v1/sources')
        expect(sources.body).toMatchObject({
            items: [
                {
                    kind: 'manual',
                },
            ],
            kinds: [
                'manual',
            ],
        })
    })
})
