import { describe, expect, it } from 'vitest'
import {
    ashbyBoard,
    greenhouseJob,
    jobPostingPage,
    leverPosting,
    plainJobPage,
    workableJob,
} from '../../test/fixtures/vacancy-sites.js'
import { FetchError } from './fetch-http.js'
import {
    ashbyJob,
    greenhouseBoardOf,
    greenhouseText,
    leverText,
    pageVacancyText,
    RAW_DOCUMENT_MAX,
    rawDocument,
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
