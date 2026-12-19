import { Hono } from 'hono';
import type { AppConfig, AppDatabase, AppEnv } from './db/types.js';
import { AppError } from './lib/errors.js';
import { apiKeyAuth, jwtAuth } from './middleware/auth.js';
import { createMcpHandler } from './routes/mcp/server.js';
import { createAccountsRouter } from './routes/v1/accounts.js';
import { createCategoriesRouter } from './routes/v1/categories.js';
import { createProfilesRouter } from './routes/v1/profiles.js';
import { createSyncRouter } from './routes/v1/sync.js';
import { createTransactionsRouter } from './routes/v1/transactions.js';

export function createApp(db: AppDatabase, config: AppConfig): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: err.message }, err.status);
    }
    if (err instanceof SyntaxError) {
      return c.json({ error: 'Invalid JSON payload' }, 400);
    }
    return c.json({ error: 'Internal server error' }, 500);
  });

  app.get('/health', (c) => {
    return c.json({ status: 'ok', time: Date.now() });
  });

  app.use('/v1/*', jwtAuth(config.jwtSecret));

  app.route('/v1/profiles', createProfilesRouter(db));
  app.route('/v1/accounts', createAccountsRouter(db));
  app.route('/v1/categories', createCategoriesRouter(db));
  app.route('/v1/transactions', createTransactionsRouter(db));
  app.route('/v1/sync', createSyncRouter(db));

  app.use('/mcp', apiKeyAuth(db));
  app.all('/mcp', createMcpHandler(db));

  return app;
}
