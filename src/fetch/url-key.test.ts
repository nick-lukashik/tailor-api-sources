import { describe, expect, it } from 'vitest'
import { httpsLink, vacancyUrlKey } from './url-key.js'

describe('vacancyUrlKey', () => {
    it.each([
        [
            'https://example.com/jobs/1',
            'https://example.com/jobs/1',
        ],
        [
            'HTTPS://WWW.Example.COM/jobs/1/',
            'https://example.com/jobs/1',
        ],
        [
            'https://example.com/jobs/1#apply',
            'https://example.com/jobs/1',
        ],
        [
            'https://example.com/jobs/1?utm_source=x&UTM_Campaign=y&gclid=1&fbclid=2&ref=a&source=b&src=c&trk=d',
            'https://example.com/jobs/1',
        ],
        [
            'https://example.com/jobs?b=2&a=1&utm_medium=mail&a=0',
            'https://example.com/jobs?a=0&a=1&b=2',
        ],
        [
            'https://example.com/',
            'https://example.com',
        ],
        [
            'http://example.com:8080/Jobs/One',
            'https://example.com:8080/Jobs/One',
        ],
        [
            'https://example.com:443/jobs',
            'https://example.com/jobs',
        ],
        [
            'https://user:secret@example.com/jobs',
            'https://example.com/jobs',
        ],
        [
            'https://jobs.www.example.com/1',
            'https://jobs.www.example.com/1',
        ],
    ])('%s → %s', (input, key) => {
        expect(vacancyUrlKey(input)).toBe(key)
    })

    it('gives the same key to the same vacancy behind tracking, www and a slash', () => {
        expect(vacancyUrlKey('https://www.example.com/jobs/7/?utm_source=feed&id=3#top')).toBe(
            vacancyUrlKey('https://example.com/jobs/7?id=3'),
        )
    })

    it.each([
        [
            'https://jobs.ashbyhq.com/ElevenLabs/CE3D5A59-fb8c-482b-bc3f-60e44576c5e0?utm_medium=x&gh_src=y',
            'https://jobs.ashbyhq.com/elevenlabs/ce3d5a59-fb8c-482b-bc3f-60e44576c5e0',
        ],
        [
            'https://jobs.ashbyhq.com/elevenlabs/ce3d5a59-fb8c-482b-bc3f-60e44576c5e0/application',
            'https://jobs.ashbyhq.com/elevenlabs/ce3d5a59-fb8c-482b-bc3f-60e44576c5e0',
        ],
        [
            'https://jobs.lever.co/examplelabs/5ac21346-8e0c-4494-8e7a-3eb92ff77902/apply?lever-source=LinkedIn',
            'https://jobs.lever.co/examplelabs/5ac21346-8e0c-4494-8e7a-3eb92ff77902',
        ],
        [
            'https://job-boards.greenhouse.io/examplelabs/jobs/4012345?gh_src=abc',
            'https://boards.greenhouse.io/examplelabs/jobs/4012345',
        ],
        [
            'https://example.com/careers?gh_jid=4012345&for=examplelabs',
            'https://boards.greenhouse.io/examplelabs/jobs/4012345',
        ],
        [
            'https://apply.workable.com/examplelabs/j/abc123def4/',
            'https://apply.workable.com/examplelabs/j/ABC123DEF4',
        ],
    ])('a board link %s → %s', (input, key) => {
        expect(vacancyUrlKey(input)).toBe(key)
    })

    it('drops the tracking params of the boards on any page', () => {
        expect(vacancyUrlKey('https://example.com/jobs/1?gh_src=a&lever-source=b&lever-origin=c')).toBe(
            'https://example.com/jobs/1',
        )
    })

    it('takes http and https as one link, and keeps the path case apart', () => {
        expect(vacancyUrlKey('http://example.com/a')).toBe(vacancyUrlKey('https://example.com/a'))
        expect(vacancyUrlKey('https://example.com/A')).not.toBe(vacancyUrlKey('https://example.com/a'))
    })

    it('rejects links that are not http(s) or not links at all', () => {
        expect(() => vacancyUrlKey('ftp://example.com/jobs')).toThrow()
        expect(() => vacancyUrlKey('javascript:alert(1)')).toThrow()
        expect(() => vacancyUrlKey('not a link')).toThrow()
    })

    it('takes an http link as https, port 80 dropped', () => {
        expect(httpsLink('http://example.com/jobs/1?a=b')).toBe('https://example.com/jobs/1?a=b')
        expect(httpsLink('HTTP://example.com:80/jobs')).toBe('https://example.com/jobs')
        expect(httpsLink('https://example.com/jobs')).toBe('https://example.com/jobs')
        expect(httpsLink('http://127.0.0.1:4100/jobs')).toBe('http://127.0.0.1:4100/jobs')
    })
})
