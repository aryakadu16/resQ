import { createApp } from './app';
import { env } from './config/env';
import { logger } from './config/logger';
import { prisma } from './database/prisma';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(`RESQ backend listening on port ${env.PORT} (${env.API_PREFIX})`);
});

async function shutdown() {
  logger.info('Shutting down gracefully...');
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
