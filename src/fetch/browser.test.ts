import { describe, expect, it } from 'vitest'
import { browserMayLoad } from './browser.js'

describe('browserMayLoad', () => {
    it('lets a page load https on 443 from public names', () => {
        expect(browserMayLoad('https://jobs.example.com/backend')).toBe(true)
        expect(browserMayLoad('https://cdn.example.com:443/app.js')).toBe(true)
        expect(browserMayLoad('data:text/plain,hello')).toBe(true)
    })

    it('refuses http, other ports, IP literals and names that are not public', () => {
        for (const url of [
            'http://jobs.example.com/backend',
            'https://jobs.example.com:8443/backend',
            'https://10.0.0.5/admin',
            'https://[::1]/',
            'https://169.254.169.254/latest/meta-data',
            'https://localhost/',
            'https://pg-rw.data.svc/',
            'https://postgres/',
            'https://api.cluster.local/',
            'file:///etc/passwd',
            'not a url',
        ])
            expect(browserMayLoad(url), url).toBe(false)
    })

    it('lets tests reach their stand-ins on loopback', () => {
        expect(browserMayLoad('http://127.0.0.1:4100/page', true)).toBe(true)
        expect(browserMayLoad('file:///etc/passwd', true)).toBe(false)
    })
})
