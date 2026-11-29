import { createServer, type Server } from 'node:http'

export type SiteReply = {
    status?: number
    contentType?: string
    headers?: Record<string, string>
    body: string
}

/**
 * A stand-in for the sites the link readers ask (the ATS APIs and the
 * vacancy pages): `on(path, reply)` serves a path with its query, every other
 * one is a 404; `requests` records what was asked. No real network.
 */
export async function startSites() {
    const routes = new Map<string, () => SiteReply>()
    const requests: string[] = []
    const server: Server = createServer((request, response) => {
        const path = request.url ?? '/'
        requests.push(path)
        const route = routes.get(path)
        const reply = (typeof route === 'function' ? route() : undefined) ?? {
            status: 404,
            contentType: 'text/plain',
            body: 'not found',
        }
        response.statusCode = reply.status ?? 200
        response.setHeader('content-type', reply.contentType ?? 'application/json')
        for (const [name, value] of Object.entries(reply.headers ?? {})) response.setHeader(name, value)
        response.end(reply.body)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    const url = `http://127.0.0.1:${address.port}`

    return {
        url,
        requests,
        /** Serves `path` (with its query) with `reply` from now on. */
        on: (path: string, reply: SiteReply | (() => SiteReply)) => {
            routes.set(path, typeof reply === 'function' ? reply : () => reply)
        },
        json: (path: string, body: unknown) => {
            routes.set(path, () => ({
                body: JSON.stringify(body),
            }))
        },
        html: (path: string, body: string) => {
            routes.set(path, () => ({
                contentType: 'text/html; charset=utf-8',
                body,
            }))
        },
        reset: () => {
            routes.clear()
            requests.length = 0
        },
        /** The env that points every reader at this stand-in. */
        env: () => ({
            FETCH_ALLOW_PRIVATE: 'true',
            FETCH_GREENHOUSE_URL: `${url}/greenhouse`,
            FETCH_LEVER_API_URL: `${url}/lever-api`,
            FETCH_LEVER_JOBS_URL: `${url}/lever-jobs`,
            FETCH_ASHBY_URL: `${url}/ashby`,
            FETCH_WORKABLE_URL: `${url}/workable`,
            FETCH_ASHBY_JOBS_URL: `${url}/ashby-jobs`,
            FETCH_TELEGRAM_URL: `${url}/telegram`,
            FETCH_BAMBOOHR_URL: `${url}/bamboohr/{company}`,
        }),
        close: () =>
            new Promise<void>(resolve => {
                server.closeAllConnections()
                server.close(() => resolve())
            }),
    }
}
export type FakeSites = Awaited<ReturnType<typeof startSites>>
