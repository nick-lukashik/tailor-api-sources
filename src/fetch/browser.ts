import { isIP } from 'node:net'
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { type Browser, chromium, type Request } from 'patchright'
import { browserConfig } from '../config/config.js'
import { FETCH_MAX_BYTES, FetchError } from './fetch-http.js'

/** A page as the browser drew it: the address it ended on and its HTML after the scripts ran. */
export type RenderedPage = {
    url: string
    html: string
}

/** The page must load in this time. */
export const BROWSER_LOAD_MS = 20_000
/** Then the browser waits up to this long for the page's own requests to settle. */
export const BROWSER_SETTLE_MS = 8_000
/** A browser nobody asked for this long is closed, so an idle pod holds no Chromium. */
const BROWSER_IDLE_MS = 2 * 60_000

/** What a page may not load: pictures, video and fonts add nothing to the text. */
const skippedTypes = new Set([
    'image',
    'media',
    'font',
])

/** Host names that are never public: the cluster's own services and the machine itself. */
const privateHost = /(^|\.)(localhost|local|internal|svc|cluster\.local)$/i

/**
 * Whether the page may make this request. Only https on its default port to a
 * public name; IP literals and the cluster's names are refused, as in
 * `safeFetch`. The NetworkPolicy of the pod lets out nothing else either (443
 * to public addresses), so this is the second fence, not the only one.
 */
export function browserMayLoad(url: string, allowPrivate = false): boolean {
    let parsed: URL
    try {
        parsed = new URL(url)
    } catch {
        return false
    }
    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') return true
    if (allowPrivate) return parsed.protocol === 'https:' || parsed.protocol === 'http:'
    if (parsed.protocol !== 'https:' || (parsed.port !== '' && parsed.port !== '443')) return false
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    if (isIP(host) !== 0 || !host.includes('.')) return false
    return !privateHost.test(host)
}

/**
 * Pages that need their scripts to show the vacancy, drawn by Chromium through
 * patchright (D-185). One headless browser per pod, started on the first page
 * and closed after two idle minutes; one page at a time, each in a fresh
 * context that keeps nothing. The browser runs with its defaults: nothing here
 * hides what it is or answers a challenge, a page that refuses it stays refused.
 */
@Injectable()
export class PageBrowser implements OnApplicationShutdown {
    private readonly logger = new Logger(PageBrowser.name)
    private browser?: Promise<Browser>
    private queue: Promise<unknown> = Promise.resolve()
    private idle?: NodeJS.Timeout

    constructor(@Inject(browserConfig.KEY) private readonly config: ConfigType<typeof browserConfig>) {}

    get enabled(): boolean {
        return this.config.enabled
    }

    /** The page after its scripts ran; one at a time per pod, the rest wait their turn. */
    render(url: string, signal?: AbortSignal): Promise<RenderedPage> {
        if (!this.config.enabled) return Promise.reject(new FetchError('browser_off', false))
        const turn = this.queue.then(() => this.renderNow(url, signal))
        this.queue = turn.catch(() => undefined)
        return turn
    }

    async onApplicationShutdown() {
        clearTimeout(this.idle)
        await this.close()
    }

    private async renderNow(url: string, signal?: AbortSignal): Promise<RenderedPage> {
        signal?.throwIfAborted()
        clearTimeout(this.idle)
        const browser = await this.open()
        const context = await browser.newContext({
            serviceWorkers: 'block',
            acceptDownloads: false,
        })
        const abort = () => void context.close().catch(() => undefined)
        signal?.addEventListener('abort', abort, {
            once: true,
        })
        try {
            await context.route('**/*', route =>
                this.allowed(route.request()) ? route.continue() : route.abort('blockedbyclient'),
            )
            const page = await context.newPage()
            const response = await page.goto(url, {
                waitUntil: 'domcontentloaded',
                timeout: BROWSER_LOAD_MS,
            })
            const status = response?.status() ?? 0
            if (status === 404 || status === 410) throw new FetchError('gone', false)
            if (status >= 400) throw new FetchError(`http_${status}`, status >= 500)
            await page
                .waitForLoadState('networkidle', {
                    timeout: BROWSER_SETTLE_MS,
                })
                .catch(() => undefined)
            const html = await page.content()
            return {
                url: page.url(),
                html: html.slice(0, FETCH_MAX_BYTES),
            }
        } catch (error) {
            if (error instanceof FetchError) throw error
            if (signal?.aborted) throw new FetchError('aborted', true)
            const timeout = error instanceof Error && error.name === 'TimeoutError'
            if (!timeout)
                this.logger.warn(
                    {
                        err: error,
                    },
                    'Browser failed on a page',
                )
            throw new FetchError(timeout ? 'browser_timeout' : 'browser_failed', false)
        } finally {
            signal?.removeEventListener('abort', abort)
            await context.close().catch(() => undefined)
            this.idle = setTimeout(() => void this.close(), BROWSER_IDLE_MS)
            this.idle.unref()
        }
    }

    private allowed(request: Request): boolean {
        if (skippedTypes.has(request.resourceType())) return false
        return browserMayLoad(request.url(), this.config.allowPrivate)
    }

    private open(): Promise<Browser> {
        if (!this.browser) {
            const launched = chromium.launch({
                headless: true,
                // /dev/shm of a pod is 64 MB; the read-only root leaves only /tmp to write.
                args: [
                    '--disable-dev-shm-usage',
                ],
            })
            this.browser = launched
            launched.then(
                browser =>
                    browser.on('disconnected', () => {
                        if (this.browser === launched) this.browser = undefined
                    }),
                (error: unknown) => {
                    if (this.browser === launched) this.browser = undefined
                    this.logger.error(
                        {
                            err: error,
                        },
                        'Browser did not start',
                    )
                },
            )
        }
        return this.browser
    }

    private async close() {
        const browser = this.browser
        this.browser = undefined
        if (browser) await (await browser.catch(() => undefined))?.close().catch(() => undefined)
    }
}
