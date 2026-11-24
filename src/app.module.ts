import { Module } from '@nestjs/common'
import type { ConfigType } from '@nestjs/config'
import { InternalAuthModule } from '@nick-lukashik/auth/nest'
import { AccessModule } from './access/access.module.js'
import { DatabaseModule } from './common/database/database.module.js'
import { HealthModule } from './common/health/health.module.js'
import { JobsModule } from './common/jobs/jobs.module.js'
import { createLoggerModule } from './common/logging/logger.module.js'
import { MessagingModule } from './common/messaging/messaging.module.js'
import { eventsExchange } from './common/messaging/topology.js'
import { MetricsModule } from './common/metrics/metrics.module.js'
import { appConfig, dbConfig, internalConfig, rabbitConfig } from './config/config.js'
import { AppConfigModule } from './config/config.module.js'
import * as schema from './db/schema.js'
import { SOURCES_PRODUCER } from './sources/sources.events.js'
import { SourcesModule } from './sources/sources.module.js'

type App = ConfigType<typeof appConfig>

/**
 * The base every service needs, then this service's own: access (id tokens or
 * the open mode, the service token for the parser), RabbitMQ for the events it
 * publishes through the outbox, pg-boss for reading links, and sources.
 */
@Module({
    imports: [
        AppConfigModule,
        createLoggerModule({
            inject: [
                appConfig.KEY,
            ],
            useFactory: (app: App) => ({
                service: app.service,
                version: app.version,
                level: app.logLevel,
            }),
        }),
        HealthModule.forRootAsync({
            inject: [
                appConfig.KEY,
            ],
            useFactory: (app: App) => ({
                shutdownDelayMs: app.shutdownDelayMs,
            }),
        }),
        MetricsModule.forRootAsync({
            inject: [
                appConfig.KEY,
            ],
            useFactory: (app: App) => ({
                service: app.service,
                version: app.version,
                port: app.metricsPort,
            }),
        }),
        DatabaseModule.forRootAsync({
            schema,
            inject: [
                dbConfig.KEY,
                appConfig.KEY,
            ],
            useFactory: (db: ConfigType<typeof dbConfig>, app: App) => ({
                url: db.url,
                max: db.max,
                applicationName: app.service,
            }),
        }),
        MessagingModule.forRootAsync({
            inject: [
                rabbitConfig.KEY,
                appConfig.KEY,
            ],
            useFactory: (rabbit: ConfigType<typeof rabbitConfig>, app: App) => ({
                url: rabbit.url,
                connectionName: app.service,
                exchanges: [
                    eventsExchange(SOURCES_PRODUCER),
                ],
            }),
        }),
        JobsModule.forRootAsync({
            inject: [
                dbConfig.KEY,
                appConfig.KEY,
            ],
            useFactory: (db: ConfigType<typeof dbConfig>, app: App) => ({
                connectionString: db.url,
                applicationName: `${app.service}-jobs`,
            }),
        }),
        AccessModule,
        InternalAuthModule.forRootAsync({
            inject: [
                internalConfig.KEY,
            ],
            useFactory: (internal: ConfigType<typeof internalConfig>) => internal.token,
        }),
        SourcesModule,
    ],
})
export class AppModule {}
