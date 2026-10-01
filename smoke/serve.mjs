import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(process.env.FRONT_DIST ?? path.join(path.dirname(fileURLToPath(import.meta.url)),'front-dist')); // katalog z builda frontu (patrz SMOKE.md) const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.json':'application/json','.woff2':'font/woff2'};
http.createServer((q,r)=>{const u=decodeURIComponent(new URL(q.url,'http://x').pathname);let f=path.join(root,u);
 if(!f.startsWith(root)||!fs.existsSync(f)||fs.statSync(f).isDirectory()) f=path.join(root,'index.html'); // SPA fallback
 r.setHeader('content-type',types[path.extname(f)]??'application/octet-stream');fs.createReadStream(f).pipe(r);}).listen(Number(process.env.SMOKE_FRONT_PORT ?? 4173),'127.0.0.1',()=>console.log('serving'));
