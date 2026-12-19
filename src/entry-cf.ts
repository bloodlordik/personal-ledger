import type { D1Database } from '@cloudflare/workers-types';
import { drizzle } from 'drizzle-orm/d1';
import { createApp } from './app.js';
import * as schema from './db/schema.js';

export interface CloudflareEnv {
  DB: D1Database;
  JWT_SECRET: string;
}

export default {
  fetch(request: Request, env: CloudflareEnv): Response | Promise<Response> {
    const db = drizzle(env.DB, { schema });
    const app = createApp(db, { jwtSecret: env.JWT_SECRET });
    return app.fetch(request);
  },
};
// клоудфлэр нода