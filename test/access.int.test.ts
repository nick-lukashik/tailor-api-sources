import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OPEN_USER_ID } from '../src/access/access.guard.js'
import { OWNER, startApp, type TestApp } from './harness.js'

describe('who may call', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp()
    })
    afterAll(async () => {
        await t?.close()
    })

    it('answers 401 without a token and to a forged one', async () => {
        const none = await t.http().get('/api/v1/runs')
        expect(none.status).toBe(401)
        expect(none.body.code).toBe('UNAUTHORIZED')
        const forged = await t
            .http()
            .get('/api/v1/runs')
            .set(
                'authorization',
                await t.identity.bearer(OWNER, {
                    roles: [
                        'tailor',
                    ],
                    signedBy: 'stranger',
                }),
            )
        expect(forged.status).toBe(401)
    })

    it('answers 403 to a person without the tailor role, and tells them so in /me', async () => {
        const visitor = await t.as(OWNER, [])
        const res = await visitor.get('/api/v1/runs')
        expect(res.status).toBe(403)
        expect(res.body.code).toBe('FORBIDDEN')
        expect((await visitor.get('/api/v1/me')).body).toEqual({
            userId: OWNER,
            allowed: false,
        })
    })

    it('opens the internal routes to the service token only', async () => {
        const id = '019a5f00-0000-7000-8000-0000000000ff'
        expect((await t.http().get(`/api/v1/internal/raw/${id}`)).status).toBe(401)
        expect((await (await t.as()).get(`/api/v1/internal/raw/${id}`)).status).toBe(401)
        expect((await t.internal().get(`/api/v1/internal/raw/${id}`)).status).toBe(404)
        // The service token is not a person.
        expect((await t.internal().get('/api/v1/runs')).status).toBe(401)
        expect((await (await t.as()).post('/api/v1/internal/raw/reread').send({})).status).toBe(401)
    })
})

describe('the open mode', () => {
    let t: TestApp

    beforeAll(async () => {
        t = await startApp({
            ACCESS_MODE: 'open',
        })
    })
    afterAll(async () => {
        await t?.close()
    })

    it('asks for nothing and makes every caller the one local person', async () => {
        const me = await t.http().get('/api/v1/me')
        expect(me.body).toEqual({
            userId: OPEN_USER_ID,
            allowed: true,
        })
        expect((await t.http().get('/api/v1/runs')).status).toBe(200)
    })

    it('still keeps the internal routes behind the service token', async () => {
        expect((await t.http().get('/api/v1/internal/raw/019a5f00-0000-7000-8000-0000000000ff')).status).toBe(401)
    })
})
