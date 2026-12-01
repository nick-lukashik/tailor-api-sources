import { registerAs } from '@nestjs/config'
import { env } from './env.js'

/** Service name: logs, metrics, connection names. */
export const SERVICE_NAME = 'tailor-api-sources'

const base = (url: string) => url.replace(/\/+$/, '')

export const appConfig = registerAs('app', () => ({
    service: SERVICE_NAME,
    nodeEnv: env().NODE_ENV,
    production: env().NODE_ENV === 'production',
    port: env().PORT,
    version: env().APP_VERSION,
    logLevel: env().LOG_LEVEL,
    trustProxyHops: env().TRUST_PROXY_HOPS,
    shutdownDelayMs: env().SHUTDOWN_DELAY_MS,
    metricsPort: env().METRICS_PORT,
}))

export const dbConfig = registerAs('db', () => ({
    url: env().DATABASE_URL,
    max: env().DATABASE_POOL_MAX,
}))

export const rabbitConfig = registerAs('rabbit', () => ({
    url: env().RABBITMQ_URL,
}))

export const accessConfig = registerAs('access', () => ({
    mode: env().ACCESS_MODE,
    jwksUrl: env().ID_JWKS_URL,
    issuer: env().TOKEN_ISSUER,
    audience: env().TOKEN_AUDIENCE,
}))

export const internalConfig = registerAs('internal', () => ({
    token: env().INTERNAL_API_TOKEN,
}))

export const browserConfig = registerAs('browser', () => ({
    enabled: env().BROWSER_ENABLED,
    allowPrivate: env().FETCH_ALLOW_PRIVATE,
}))

export const fetchConfig = registerAs('fetch', () => ({
    allowPrivate: env().FETCH_ALLOW_PRIVATE,
    greenhouseUrl: base(env().FETCH_GREENHOUSE_URL),
    leverApiUrl: base(env().FETCH_LEVER_API_URL),
    leverJobsUrl: base(env().FETCH_LEVER_JOBS_URL),
    ashbyUrl: base(env().FETCH_ASHBY_URL),
    workableUrl: base(env().FETCH_WORKABLE_URL),
    ashbyJobsUrl: base(env().FETCH_ASHBY_JOBS_URL),
    telegramUrl: base(env().FETCH_TELEGRAM_URL),
    bamboohrUrl: base(env().FETCH_BAMBOOHR_URL),
}))
