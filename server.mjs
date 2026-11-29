import http from 'node:http';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.dirname(fileURLToPath(import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.spz': 'application/octet-stream',
  '.ply': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg'
};

async function resolveFile(pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  let candidate = path.resolve(root, '.' + rel);
  if (!candidate.startsWith(root + path.sep) && candidate !== root) {
    return { status: 403 };
  }
  try {
    let info = await stat(candidate);
    if (info.isDirectory()) {
      candidate = path.join(candidate, 'index.html');
      info = await stat(candidate);
    }
    if (!info.isFile()) return { status: 404 };
    return { status: 200, file: candidate, info };
  } catch {
    return { status: 404 };
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405).end();
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const resolved = await resolveFile(pathname);
    if (resolved.status !== 200) {
      res.writeHead(resolved.status).end();
      return;
    }
    const { file, info } = resolved;
    res.writeHead(200, {
      'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': info.size,
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    (await open(file)).createReadStream().on('error', () => res.destroy()).pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});

const host = process.env.ARCHIVE404_HOST || '127.0.0.1';
const port = Number(process.env.ARCHIVE404_PORT || 0);

server.listen(port, host, () => {
  const addr = server.address();
  const url = `http://${host}:${addr.port}/`;
  console.log('====================================================');
  console.log('  第404号档案馆 · 白色展厅与记忆画廊整合版');
  console.log('  访问地址: ' + url);
  console.log('  关闭窗口即可停止本地服务。');
  console.log('====================================================');
  if (process.argv.includes('--open') && process.platform === 'win32') {
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }).unref();
  }
});
