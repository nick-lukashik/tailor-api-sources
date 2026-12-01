import { z } from 'zod'
import {
    baseEnvSchema,
    defineEnv,
    metricsEnvSchema,
    postgresEnvSchema,
    rabbitEnvSchema,
} from '../common/config/define-env.js'

/** `token`: access tokens of id-api; `open`: no accounts, everyone is one local person. */
export const accessModes = [
    'token',
    'open',
] as const

/** Every variable this service reads. Nothing else touches process.env. */
export const envSchema = baseEnvSchema
    .extend(postgresEnvSchema.shape)
    .extend(rabbitEnvSchema.shape)
    .extend(metricsEnvSchema.shape)
    .extend({
        /** `open` is for local stands and e2e only: no token is asked for. Refused in production. */
        ACCESS_MODE: z.enum(accessModes).default('token'),
        /** Access tokens of id-api (JWKS, issuer, audience). */
        ID_JWKS_URL: z.url().default('http://id-api.prod.svc/.well-known/jwks.json'),
        TOKEN_ISSUER: z.url().default('https://id.nick-lukashik.com'),
        TOKEN_AUDIENCE: z.string().min(1).default('nick-lukashik'),
        /** The token other services call `/api/v1/internal/*` with (the parser). */
        INTERNAL_API_TOKEN: z.string().min(32, {
            error: 'at least 32 characters',
        }),
        /** Tests only: a link may point at a private address (the stand-ins on 127.0.0.1). Refused in production. */
        FETCH_ALLOW_PRIVATE: z.stringbool().default(false),
        /**
         * Pages that show the vacancy only through their scripts are drawn by Chromium (patchright, D-185).
         * Needs the browser in the image (`Dockerfile`) or `pnpm exec patchright install --only-shell chromium`.
         */
        BROWSER_ENABLED: z.stringbool().default(true),
        /** The public APIs of the job boards the readers ask; set only to point tests at stand-ins. */
        FETCH_GREENHOUSE_URL: z.url().default('https://boards-api.greenhouse.io'),
        FETCH_LEVER_API_URL: z.url().default('https://api.lever.co'),
        FETCH_LEVER_JOBS_URL: z.url().default('https://jobs.lever.co'),
        FETCH_ASHBY_URL: z.url().default('https://api.ashbyhq.com'),
        FETCH_WORKABLE_URL: z.url().default('https://apply.workable.com'),
        /** The job pages of Ashby, read for a job that is not on the public board. */
        FETCH_ASHBY_JOBS_URL: z.url().default('https://jobs.ashbyhq.com'),
        FETCH_TELEGRAM_URL: z.url().default('https://t.me'),
        /** `{company}` is replaced with the company's subdomain. */
        FETCH_BAMBOOHR_URL: z
            .string()
            .refine(value => value.includes('{company}') && URL.canParse(value.replace('{company}', 'example')), {
                error: 'a URL with {company}',
            })
            .default('https://{company}.bamboohr.com'),
    })
    .refine(value => !(value.ACCESS_MODE === 'open' && value.NODE_ENV === 'production'), {
        error: 'ACCESS_MODE=open is for local stands and tests only, never in production',
        path: [
            'ACCESS_MODE',
        ],
    })
    .refine(value => !(value.FETCH_ALLOW_PRIVATE && value.NODE_ENV === 'production'), {
        error: 'FETCH_ALLOW_PRIVATE is for tests only, never in production',
        path: [
            'FETCH_ALLOW_PRIVATE',
        ],
    })

export type Env = z.output<typeof envSchema>

export const env = defineEnv(envSchema)
