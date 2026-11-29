import { describe, expect, it } from 'vitest'
import { THROTTLED_ATTEMPTS, throttleDelaySeconds, throttledJobId } from './fetch.job.js'

describe('reading a link again after a 429', () => {
    it('waits 30 s doubling each time, with ±20 % jitter, about 15 minutes over all the attempts', () => {
        const middle = () => 0.5
        const waits = Array.from(
            {
                length: THROTTLED_ATTEMPTS - 1,
            },
            (_, index) => throttleDelaySeconds(index + 1, undefined, middle),
        )
        expect(waits).toEqual([
            30,
            60,
            120,
            240,
            480,
        ])
        expect(waits.reduce((sum, wait) => sum + wait, 0)).toBeGreaterThan(14 * 60)
        expect(throttleDelaySeconds(1, undefined, () => 0)).toBe(24)
        expect(throttleDelaySeconds(1, undefined, () => 0.999)).toBe(36)
    })

    it('never sooner than the Retry-After of the site, never later than 15 minutes', () => {
        const middle = () => 0.5
        expect(throttleDelaySeconds(1, 90_000, middle)).toBe(90)
        expect(throttleDelaySeconds(3, 1_000, middle)).toBe(120)
        expect(throttleDelaySeconds(1, 86_400_000, middle)).toBe(900)
        expect(throttleDelaySeconds(10, undefined, middle)).toBe(900)
    })

    it('gives each retry of an item its own stable job id', () => {
        const rawId = '019a5f00-0000-7000-8000-0000000000c1'
        const first = throttledJobId(rawId, 1)
        expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
        expect(throttledJobId(rawId, 1)).toBe(first)
        expect(throttledJobId(rawId, 2)).not.toBe(first)
        expect(throttledJobId('019a5f00-0000-7000-8000-0000000000c2', 1)).not.toBe(first)
    })
})
