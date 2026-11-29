import { describe, expect, it } from 'vitest'
import { FetchError } from './fetch-http.js'
import { HostLimiter } from './host-limiter.js'

const deferred = () => {
    let resolve: () => void = () => {}
    const promise = new Promise<void>(done => {
        resolve = done
    })
    return {
        promise,
        resolve,
    }
}

describe('HostLimiter', () => {
    it('runs at most the limit per host at once, the rest in order, other hosts apart', async () => {
        const limiter = new HostLimiter(2)
        const gates = [
            deferred(),
            deferred(),
            deferred(),
            deferred(),
        ]
        const started: number[] = []
        const runs = gates.map((gate, index) =>
            limiter.run('Jobs.Example.com', async () => {
                started.push(index)
                await gate.promise
                return index
            }),
        )
        const other = limiter.run('other.example.com', async () => 'other')
        await expect(other).resolves.toBe('other')
        await expect
            .poll(() => started)
            .toEqual([
                0,
                1,
            ])
        expect(limiter.running('jobs.example.com')).toBe(2)
        gates[1]?.resolve()
        await expect
            .poll(() => started)
            .toEqual([
                0,
                1,
                2,
            ])
        expect(limiter.running('jobs.example.com')).toBe(2)
        gates[0]?.resolve()
        gates[2]?.resolve()
        gates[3]?.resolve()
        await expect(Promise.all(runs)).resolves.toEqual([
            0,
            1,
            2,
            3,
        ])
        expect(limiter.running('jobs.example.com')).toBe(0)
    })

    it('frees the slot when a task fails', async () => {
        const limiter = new HostLimiter(1)
        await expect(
            limiter.run('jobs.example.com', async () => {
                throw new Error('boom')
            }),
        ).rejects.toThrow('boom')
        await expect(limiter.run('jobs.example.com', async () => 'next')).resolves.toBe('next')
        expect(limiter.running('jobs.example.com')).toBe(0)
    })

    it('ends a wait with a retryable timeout when its signal aborts, and the queue goes on', async () => {
        const limiter = new HostLimiter(1)
        const gate = deferred()
        const first = limiter.run('jobs.example.com', () => gate.promise)
        const controller = new AbortController()
        const waiting = limiter.run('jobs.example.com', async () => 'never', controller.signal)
        const third = limiter.run('jobs.example.com', async () => 'third')
        controller.abort()
        const error = await waiting.catch((reason: unknown) => reason)
        expect(error).toBeInstanceOf(FetchError)
        expect(error).toMatchObject({
            code: 'timeout',
            retryable: true,
        })
        gate.resolve()
        await first
        await expect(third).resolves.toBe('third')
        await expect(limiter.run('jobs.example.com', async () => 'x', AbortSignal.abort())).rejects.toBeInstanceOf(
            FetchError,
        )
    })
})
