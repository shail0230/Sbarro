const fs = require('node:fs');
const path = require('node:path');

const projectDir = path.resolve(__dirname, '..');
const sourceDir = path.join(projectDir, 'public');
const outputDir = path.join(projectDir, 'netlify-dist');
const rawBackendUrl = (process.env.BACKEND_URL || '').trim();
let backendUrl;
if (rawBackendUrl) {
  try {
    backendUrl = new URL(rawBackendUrl);
  } catch {
    console.error('BACKEND_URL must be a valid absolute URL, such as https://sbarro-api.example.com.');
    process.exit(1);
  }

  if (!['https:', 'http:'].includes(backendUrl.protocol) || backendUrl.username || backendUrl.password || backendUrl.pathname !== '/' || backendUrl.search || backendUrl.hash) {
    console.error('BACKEND_URL must be an HTTP(S) origin without credentials, query, or fragment.');
    process.exit(1);
  }

  if (backendUrl.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(backendUrl.hostname)) {
    console.error('Use HTTPS for a public BACKEND_URL.');
    process.exit(1);
  }
}

fs.rmSync(outputDir, { recursive: true, force: true });
fs.cpSync(sourceDir, outputDir, { recursive: true });

const redirects = ['/admin /admin.html 200'];
if (backendUrl) {
  redirects.unshift(
    `/api/* ${backendUrl.origin}/api/:splat 200!`,
    `/wheel ${backendUrl.origin}/wheel 200!`
  );
  console.log(`Prepared Netlify site with API and wheel proxy to ${backendUrl.origin}.`);
} else {
  console.warn('BACKEND_URL is not set. Built a static preview; OTP, spins, admin data, and other API features will not work until you set BACKEND_URL and redeploy.');
}

fs.writeFileSync(path.join(outputDir, '_redirects'), `${redirects.join('\n')}\n`, { mode: 0o644 });
