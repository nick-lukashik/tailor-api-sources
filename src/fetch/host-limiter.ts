import { FetchError } from './fetch-http.js'

/** Requests a pod sends to one host at a time. */
export const HOST_CONCURRENCY = 2

type Waiter = {
    start: () => void
    cancel: () => void
}

/**
 * At most `limit` requests to one host at a time, in this process; the rest
 * wait in order. A wait ends with `timeout` when its signal aborts. Two pods
 * mean up to twice the limit per host.
 */
export class HostLimiter {
    private readonly active = new Map<string, number>()
    private readonly waiting = new Map<string, Waiter[]>()

    constructor(readonly limit = HOST_CONCURRENCY) {}

    async run<T>(host: string, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        const key = host.toLowerCase()
        await this.acquire(key, signal)
        try {
            return await task()
        } finally {
            this.release(key)
        }
    }

    /** Requests running now to `host` (for tests and metrics). */
    running(host: string): number {
        return this.active.get(host.toLowerCase()) ?? 0
    }

    private acquire(key: string, signal?: AbortSignal): Promise<void> {
        if (signal?.aborted) return Promise.reject(new FetchError('timeout', true))
        const running = this.active.get(key) ?? 0
        if (running < this.limit) {
            this.active.set(key, running + 1)
            return Promise.resolve()
        }
        return new Promise((resolve, reject) => {
            const queue = this.waiting.get(key) ?? []
            const onAbort = () => waiter.cancel()
            const waiter: Waiter = {
                start: () => {
                    signal?.removeEventListener('abort', onAbort)
                    resolve()
                },
                cancel: () => {
                    const list = this.waiting.get(key) ?? []
                    const index = list.indexOf(waiter)
                    if (index >= 0) list.splice(index, 1)
                    if (list.length === 0) this.waiting.delete(key)
                    reject(new FetchError('timeout', true))
                },
            }
            queue.push(waiter)
            this.waiting.set(key, queue)
            signal?.addEventListener('abort', onAbort, {
                once: true,
            })
        })
    }

    private release(key: string) {
        const queue = this.waiting.get(key)
        const next = queue?.shift()
        if (queue && queue.length === 0) this.waiting.delete(key)
        // The slot passes to the next waiter as is; the count changes only when nobody waits.
        if (next) {
            next.start()
            return
        }
        const running = (this.active.get(key) ?? 1) - 1
        if (running <= 0) this.active.delete(key)
        else this.active.set(key, running)
    }
}
