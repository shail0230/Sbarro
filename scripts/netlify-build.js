const fs = require('node:fs');
const path = require('node:path');

const projectDir = path.resolve(__dirname, '..');
const sourceDir = path.join(projectDir, 'public');
const outputDir = path.join(projectDir, 'netlify-dist');
const isPreview = process.env.PREVIEW_MODE !== 'false';
const rawBackendUrl = isPreview ? '' : (process.env.BACKEND_URL || '').trim();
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
fs.mkdirSync(path.join(outputDir, 'pages'), { recursive: true });
fs.copyFileSync(path.join(projectDir, 'pages', 'wheel.html'), path.join(outputDir, 'wheel.html'));
fs.writeFileSync(path.join(outputDir, 'preview-mode.js'), `window.SBARRO_PREVIEW_MODE=${isPreview};\n`, { mode: 0o644 });
for (const file of ['entry.js', 'wheel.js']) {
  const target = path.join(outputDir, file);
  const source = fs.readFileSync(target, 'utf8');
  fs.writeFileSync(target, source.replace('const preview=window.SBARRO_PREVIEW_MODE===true;', `const preview=${isPreview};`), { mode: 0o644 });
}

const redirects = ['/admin /admin.html 200'];
if (backendUrl) {
  redirects.unshift(
    `/api/* ${backendUrl.origin}/api/:splat 200!`,
    `/wheel ${backendUrl.origin}/wheel 200!`
  );
  console.log(`Prepared Netlify site with API and wheel proxy to ${backendUrl.origin}.`);
} else {
  console.log('Prepared standalone client preview. Use OTP 123456; entries and offers are simulated in the browser.');
}

if (!backendUrl) redirects.unshift('/wheel /wheel.html 200');

fs.writeFileSync(path.join(outputDir, '_redirects'), `${redirects.join('\n')}\n`, { mode: 0o644 });
