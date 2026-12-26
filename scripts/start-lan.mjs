import os from 'node:os';

const port = Number(process.env.PORT) || 3000;
const interfaces = os.networkInterfaces();
const urls = [`http://localhost:${port}`];

for (const entries of Object.values(interfaces)) {
  if (!entries) continue;
  for (const entry of entries) {
    if (entry.family === 'IPv4' && !entry.internal) {
      urls.push(`http://${entry.address}:${port}`);
    }
  }
}

console.log('LAN URLs (placeholder - start server with `npm start`):');
for (const url of urls) {
  console.log(`  - ${url}`);
}
