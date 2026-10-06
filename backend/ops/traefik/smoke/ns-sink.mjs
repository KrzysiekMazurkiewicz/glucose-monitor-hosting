// Stand-in for a Nightscout container in the Traefik smoke test (../smoke.sh): port 1337 like ns-<sub>; counts uploaded bytes
// (xDrip/AAPS uploads must not be cut by a proxy body limit or read timeout) and reports the forwarded headers it got.
import { createServer } from 'node:http';

createServer((req, res) => {
  let bytes = 0;
  req.on('data', (chunk) => { bytes += chunk.length; });
  req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ method: req.method, bytes, xff: req.headers['x-forwarded-for'] ?? null, proto: req.headers['x-forwarded-proto'] ?? null }));
  });
}).listen(1337, '0.0.0.0', () => console.log('ns sink up'));
