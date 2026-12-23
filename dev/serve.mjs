// Servidor local que imita a GitHub Pages: lo que no existe responde 404.html
// con estado 404, que es lo que hace funcionar /i/<token> y /b/<id>.
// Uso: node dev/serve.mjs [puerto]
import {createReadStream, existsSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import {extname, join, normalize, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = normalize(join(fileURLToPath(import.meta.url), '..', '..'));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const port = Number(process.argv[2] ?? 8080);

createServer((req, res) => {
  let file = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (file.startsWith(root) && existsSync(file) && statSync(file).isDirectory()) {
    file = join(file, 'index.html');
  }
  const found =
    file.startsWith(root) && !file.includes(`${sep}.git${sep}`) && existsSync(file);
  if (!found) file = join(root, '404.html');
  res.writeHead(found ? 200 : 404, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
