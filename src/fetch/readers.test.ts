import { describe, expect, it } from 'vitest'
import {
    ashbyBoard,
    ashbyJobPage,
    ashbyUnlistedJobId,
    bambooDetail,
    greenhouseJob,
    jobPostingPage,
    leverPosting,
    plainJobPage,
    telegramEmbedPage,
    telegramEmptyEmbedPage,
    telegramMissingEmbedPage,
    telegramPlainPage,
    workableJob,
} from '../../test/fixtures/vacancy-sites.js'
import { FetchError } from './fetch-http.js'
import {
    ashbyJob,
    ashbyPageJob,
    bambooText,
    greenhouseBoardOf,
    greenhouseText,
    leverText,
    pageVacancyText,
    RAW_DOCUMENT_MAX,
    rawDocument,
    telegramEmbedText,
    telegramPageText,
    telegramPostMissing,
    windowData,
    workableText,
} from './readers.js'

describe('texts of the job boards', () => {
    it('Greenhouse: the title, company and location over the unescaped description', () => {
        const text = greenhouseText(greenhouseJob)
        expect(text.split('\n').slice(0, 3)).toEqual([
            'Senior Backend Engineer',
            'Example Labs',
            'Remote, EU',
        ])
        expect(text).toContain('Build the order API in Node.js')
        expect(text).not.toContain('<')
    })

    it('Lever: the description, its lists and the additional part', () => {
        const text = leverText(leverPosting, 'examplelabs')
        expect(text).toContain('Frontend Engineer\nexamplelabs\nRemote, Full-time')
        expect(text).toContain('Requirements')
        expect(text).toContain('React')
        expect(text).toContain('We hire worldwide.')
    })

    it('Ashby: the job of the board by id, with the pay line, and the job itself', () => {
        const [first] = ashbyBoard.jobs
        const { text, job } = ashbyJob(ashbyBoard, 'examplelabs', (first?.id ?? '').toUpperCase())
        expect(text).toContain(first?.title)
        expect(job).toMatchObject({
            id: first?.id,
        })
        expect(() => ashbyJob(ashbyBoard, 'examplelabs', '00000000-0000-0000-0000-000000000000')).toThrow(FetchError)
    })

    it('Workable: the description with requirements and benefits', () => {
        const text = workableText(workableJob, 'examplelabs')
        expect(text).toContain(workableJob.title)
        expect(text).toContain('Requirements')
    })

    it('a page: its JobPosting when it has one, else the main content', () => {
        expect(pageVacancyText(jobPostingPage)).toContain('Keep the platform up.')
        const plain = pageVacancyText(plainJobPage)
        expect(plain).toContain('QA Engineer')
        expect(plain).not.toContain('Privacy')
    })

    it('refuses an answer of another shape', () => {
        expect(() => ashbyJob({}, 'x', 'y')).toThrow(FetchError)
    })
})

describe('Ashby job page', () => {
    it('takes an unlisted job from the app data, with the company name and the pay line', () => {
        const { text, job } = ashbyPageJob(ashbyJobPage, 'examplelabs', ashbyUnlistedJobId.toUpperCase())
        expect(text.split('\n').slice(0, 3)).toEqual([
            'Platform Engineer',
            'Example Labs',
            'Berlin, Hybrid, FullTime',
        ])
        expect(text).toContain('Example Labs runs "{braces}" and builds tools for logistics.')
        expect(text).toContain('Compensation: €70K – €90K')
        expect(job).toMatchObject({
            isListed: false,
        })
    })

    it('is gone when the data has another job or none, and a bad answer without the data', () => {
        const gone = (html: string) => {
            try {
                ashbyPageJob(html, 'examplelabs', ashbyUnlistedJobId)
                return 'ok'
            } catch (error) {
                return (error as FetchError).code
            }
        }
        expect(gone(ashbyJobPage.replace(ashbyUnlistedJobId, '00000000-0000-4000-8000-000000000000'))).toBe('gone')
        expect(gone('<script>window.__appData = {"posting":null};</script>')).toBe('gone')
        expect(gone('<html><body>Loading</body></html>')).toBe('bad_response')
    })

    it('reads the object a page assigns, braces and quotes in strings included', () => {
        expect(windowData('<script>window.__x = {"a":"}{\\"","b":{"c":1}};</script>', '__x')).toEqual({
            a: '}{"',
            b: {
                c: 1,
            },
        })
        expect(windowData('<script>window.__x = {"a":</script>', '__x')).toBeUndefined()
        expect(windowData('<script>window.__y = {}</script>', '__x')).toBeUndefined()
    })
})

describe('Telegram post', () => {
    it('takes the text of the embed view with its line breaks, under the channel name', () => {
        const text = telegramEmbedText(telegramEmbedPage, 'examplejobs')
        const lines = text.split('\n')
        expect(lines[0]).toBe('Example Jobs')
        expect(lines).toContain('🔥 Senior Node.js Engineer at Example Labs!')
        expect(lines).toContain('Remote, EU')
        expect(text).toContain('Apply: example.com/jobs/42')
        expect(text).not.toContain('1.2K')
        expect(text.length).toBeGreaterThan(200)
    })

    it('has no text in a view without one, and knows a missing post', () => {
        expect(telegramEmbedText(telegramEmptyEmbedPage, 'examplejobs')).toBe('')
        expect(telegramPostMissing(telegramMissingEmbedPage)).toBe(true)
        expect(telegramPostMissing(telegramEmbedPage)).toBe(false)
    })

    it('falls back to the og:description of the plain page', () => {
        const text = telegramPageText(telegramPlainPage, 'examplejobs')
        expect(text.split('\n').slice(0, 4)).toEqual([
            'Example Jobs',
            '',
            'Backend Engineer at Example Labs & friends',
            'Remote, EU',
        ])
        expect(telegramPageText('<html><head></head></html>', 'examplejobs')).toBe('')
    })
})

describe('BambooHR posting', () => {
    it('the title, place and kind over the description, the pay and the experience', () => {
        const text = bambooText(bambooDetail, 'examplelabs')
        expect(text.split('\n').slice(0, 3)).toEqual([
            'Senior Frontend Developer',
            'examplelabs',
            'Lisbon, Portugal, Contractor',
        ])
        expect(text).toContain('Example Labs builds tools for couriers.')
        expect(text).toContain('Compensation: €4,000 – €5,000 / month')
        expect(text).toContain('Experience: Experienced')
        expect(() =>
            bambooText(
                {
                    result: {},
                },
                'examplelabs',
            ),
        ).toThrow(FetchError)
    })
})

describe('greenhouseBoardOf', () => {
    it('finds the board a careers page embeds', () => {
        expect(
            greenhouseBoardOf(
                '<script src="https://boards.greenhouse.io/embed/job_board/js?for=examplelabs"></script>',
            ),
        ).toBe('examplelabs')
        expect(greenhouseBoardOf('<a href="https://job-boards.greenhouse.io/examplelabs/jobs/1">x</a>')).toBe(
            'examplelabs',
        )
        expect(greenhouseBoardOf('<p>No board here</p>')).toBeUndefined()
    })
})

describe('rawDocument', () => {
    it('keeps a document whole up to the limit and marks a cut one', () => {
        expect(rawDocument('page.html', 'https://example.com', 'html', '<p>x</p>')).toEqual({
            kind: 'page.html',
            url: 'https://example.com',
            format: 'html',
            body: '<p>x</p>',
            truncated: false,
        })
        const cut = rawDocument('page.html', 'https://example.com', 'html', 'x'.repeat(RAW_DOCUMENT_MAX + 1))
        expect(cut.body).toHaveLength(RAW_DOCUMENT_MAX)
        expect(cut.truncated).toBe(true)
    })
})
