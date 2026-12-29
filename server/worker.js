import { json, cors, authenticate, hasJwtSecret } from './utils/d1.js';
import { authRoutes } from './routes/auth.js';
import { medicineRoutes } from './routes/medicines.js';
import { inventoryRoutes } from './routes/inventory.js';
import { posRoutes } from './routes/pos.js';
import { customerRoutes } from './routes/customers.js';
import { supplierRoutes } from './routes/suppliers.js';
import { prescriptionRoutes } from './routes/prescriptions.js';
import { reportRoutes } from './routes/reports.js';
import { aiRoutes } from './routes/ai.js';
import { notificationRoutes } from './routes/notifications.js';
import { settingsRoutes } from './routes/settings.js';
import { employeeRoutes } from './routes/employees.js';

const routeMap = {
  auth: authRoutes,
  medicines: medicineRoutes,
  inventory: inventoryRoutes,
  pos: posRoutes,
  customers: customerRoutes,
  suppliers: supplierRoutes,
  prescriptions: prescriptionRoutes,
  reports: reportRoutes,
  ai: aiRoutes,
  notifications: notificationRoutes,
  settings: settingsRoutes,
  employees: employeeRoutes,
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return cors();
    }

    const url = new URL(request.url);
    const fullPath = url.pathname;

    if (fullPath === '/api/health') {
      return json({ status: 'ok', timestamp: new Date().toISOString() });
    }

    if (!fullPath.startsWith('/api/')) {
      if (env.ASSETS) {
        let assetResponse = await env.ASSETS.fetch(request);
        if (assetResponse.status === 404) {
          const indexRequest = new URL(request.url);
          indexRequest.pathname = '/index.html';
          assetResponse = await env.ASSETS.fetch(new Request(indexRequest.toString(), request));
        }
        return assetResponse;
      }
      return json({ error: 'Not found' }, 404);
    }

    const db = env.DB;
    if (!db) return json({ error: 'Database unavailable' }, 503);

    const afterApi = fullPath.slice(5);
    const parts = afterApi.split('/').filter(Boolean);
    const routeKey = parts[0];

    if (!Object.hasOwn(routeMap, routeKey)) {
      return json({ error: 'Not found' }, 404);
    }

    const subPath = '/' + parts.slice(1).join('/');

    if (!hasJwtSecret(env)) return json({ error: 'Authentication unavailable' }, 503);

    // Sign-in and disabled legacy public auth endpoints never get access to other routes.
    const publicAuth = routeKey === 'auth' && request.method === 'POST' &&
      ['login', 'unlock', 'forgot-password', 'reset-password', 'google'].includes(parts[1]);
    if (!publicAuth) {
      const user = await authenticate(request, env);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      if (routeKey === 'employees' && !['admin', 'manager'].includes(user.role)) {
        return json({ error: 'Forbidden' }, 403);
      }
      if (routeKey === 'reports' && parts[1] !== 'dashboard' &&
          !['admin', 'manager'].includes(user.role)) {
        return json({ error: 'Forbidden' }, 403);
      }
    }

    // Prevent unreviewed transfer of pharmacy information to external AI providers.
    if (routeKey === 'ai' && request.method === 'POST') {
      return json({ error: 'External AI requests are disabled pending privacy review' }, 503);
    }

    try {
      return await routeMap[routeKey](request, env, subPath, db);
    } catch (error) {
      console.error(`Error in ${routeKey} route:`, error);
      return json({ error: 'Internal server error' }, 500);
    }
  },
};
