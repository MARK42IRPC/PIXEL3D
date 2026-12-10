import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function sendFile(req, res, filename, contentType) {
  const info = await stat(filename);
  if (!info.isFile()) throw new Error('不是普通文件');
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': info.size, 'Cache-Control': 'no-store' });
  if (req.method === 'HEAD') res.end();
  else await pipeline(createReadStream(filename), res);
}

/** TypeScript is loaded via SSR with no listener, HMR, or repository watcher. */
export async function startHarness({ logLevel = 'error' } = {}) {
  const vite = await createServer({
    root: ROOT,
    configFile: false,
    logLevel,
    publicDir: false,
    server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  });
  let activeHttp = null;

  return {
    load: (id) => vite.ssrLoadModule(id),
    async openBrowser({ file, kind }) {
      if (activeHttp) throw new Error('当前 harness 已有浏览器任务');
      if (kind !== 'studio' && kind !== 'glb' && kind !== 'bake') throw new Error('未知的浏览器页面');
      const source = file === undefined ? null : path.resolve(file);
      if (!source && kind === 'glb') throw new Error('GLB 回读需要输入文件');
      if (source && !(await stat(source)).isFile()) throw new Error('浏览器资源必须是普通文件');
      if (activeHttp) throw new Error('当前 harness 已有浏览器任务');
      const asset = `/__pixel3d_asset/${randomUUID()}/${kind === 'glb' ? 'model.glb' : 'model.json'}`;
      const entry = `/tools/agent/studio/${kind}.html`;
      const script = kind === 'bake' ? null : `/tools/agent/studio/${kind === 'studio' ? 'studio' : 'glb-check'}.js`;
      const http = createHttpServer((req, res) => {
        const notFound = () => { if (!res.headersSent) res.writeHead(404).end(); };
        if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
        const pathname = req.url?.split('?')[0] ?? '';
        if (pathname === '/favicon.ico') return res.writeHead(204).end();
        if (source && pathname === asset) {
          const type = kind === 'glb' ? 'model/gltf-binary' : 'application/json';
          void sendFile(req, res, source, type).catch(notFound);
          return;
        }
        if (/^\/hdri\/(studio|sunset|night)\.exr$/.test(pathname)) {
          void sendFile(req, res, path.join(ROOT, 'public', pathname.slice(1)), 'application/octet-stream').catch(notFound);
          return;
        }
        // Forward source modules and the fixed Vite client paths used by the
        // headless pages and baking worker. Keep @fs and artifacts unreachable.
        const moduleRoute = /^\/src\/(?:[\w-]+\/)*[\w.-]+\.ts$/.test(pathname)
          || /^\/node_modules\/\.vite\/deps\/[\w.-]+\.js$/.test(pathname)
          || pathname === '/@vite/client' || pathname === '/@vite/env'
          || /^\/node_modules\/(?:\.pnpm\/vite@[\w@+._-]+\/node_modules\/)?vite\/dist\/client\/env\.mjs$/.test(pathname);
        if (pathname === entry) {
          // The headless pages need no Vite HTML/HMR injection.
          void sendFile(req, res, path.join(ROOT, entry.slice(1)), 'text/html; charset=utf-8').catch(notFound);
        } else if (pathname === script || moduleRoute) {
          vite.middlewares(req, res, notFound);
        } else notFound();
      });
      activeHttp = http;
      let closing;
      const close = () => closing ??= new Promise((resolve, reject) => {
        http.close((error) => {
          if (activeHttp === http) activeHttp = null;
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
          else resolve();
        });
        http.closeAllConnections();
      });
      try {
        await new Promise((resolve, reject) => {
          http.once('error', reject);
          http.listen(0, '127.0.0.1', resolve);
        });
        const origin = `http://127.0.0.1:${http.address().port}`;
        return { pageUrl: origin + entry, assetUrl: origin + asset, close };
      } catch (error) {
        await close();
        throw error;
      }
    },
    async close() {
      try {
        if (activeHttp) {
          const http = activeHttp;
          activeHttp = null;
          const closing = new Promise((resolve) => http.close(resolve));
          http.closeAllConnections();
          await closing;
        }
      } finally {
        await vite.close();
      }
    },
  };
}

export function relativeToRoot(target) {
  const relative = path.relative(ROOT, target);
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
    ? target : relative.split(path.sep).join('/');
}
