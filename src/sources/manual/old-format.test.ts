import { describe, expect, it } from 'vitest'
import { readOldFormat } from './old-format.js'

describe('readOldFormat', () => {
    it('reads the intake file of the old Tailor', () => {
        expect(
            readOldFormat({
                items: [
                    {
                        url: 'https://jobs.example.com/1',
                        text: ' Backend engineer ',
                    },
                    {
                        text: 'Frontend engineer',
                    },
                ],
            }),
        ).toEqual({
            candidates: [
                {
                    url: 'https://jobs.example.com/1',
                    text: 'Backend engineer',
                },
                {
                    text: 'Frontend engineer',
                },
            ],
            skipped: 0,
        })
    })

    it('reads a list, one vacancy and `rawText`, ignoring other fields', () => {
        expect(
            readOldFormat([
                {
                    link: 'https://jobs.example.com/2',
                    title: 'Engineer',
                    questions: [],
                },
            ])?.candidates,
        ).toEqual([
            {
                url: 'https://jobs.example.com/2',
            },
        ])
        expect(
            readOldFormat({
                company: 'acme',
                rawText: 'A posting',
            })?.candidates,
        ).toEqual([
            {
                text: 'A posting',
            },
        ])
    })

    it('counts entries with neither a link nor a text, and drops a link that is not http', () => {
        expect(
            readOldFormat({
                vacancies: [
                    {
                        url: 'ftp://example.com/x',
                    },
                    {
                        url: 'javascript:alert(1)',
                        text: 'Text',
                    },
                ],
            }),
        ).toEqual({
            candidates: [
                {
                    text: 'Text',
                },
            ],
            skipped: 1,
        })
    })

    it.each([
        [
            'a string',
            'x',
        ],
        [
            'a number',
            1,
        ],
        [
            'null',
            null,
        ],
    ])('refuses %s', (_, file) => {
        expect(readOldFormat(file)).toBeUndefined()
    })
})
