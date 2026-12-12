// Minifies front-end assets into public/dist/*.min.(js|css).
// Semantics-preserving: no bundling, no identifier renaming (data-on-click="..."
// handlers (inline-actions.js) reference globals by name), whitespace + syntax minification only.
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const PUBLIC = path.join(__dirname, '..', 'public');
const DIST = path.join(PUBLIC, 'dist');

const JS = ['app_v3.js', 'api_v3.js', 'mobile.js', 'brand_experience.js', 'report_registry.js', 'inline-actions.js', 'login.js', 'signup.js', 'reset-password.js', 'admin.js', 'kurum.js', 'landing.js'];
const CSS = ['style.css', 'billing.css', 'media-watch.css', 'admin.css', 'landing.css'];

async function main() {
    fs.rmSync(DIST, { recursive: true, force: true });
    fs.mkdirSync(DIST, { recursive: true });
    for (const f of [...JS, ...CSS]) {
        const isJs = f.endsWith('.js');
        const out = path.join(DIST, f.replace(/\.(js|css)$/, '.min.$1'));
        await esbuild.build({
            entryPoints: [path.join(PUBLIC, f)],
            outfile: out,
            bundle: false,
            minifyWhitespace: true,
            minifySyntax: true,
            minifyIdentifiers: false,
            target: isJs ? 'es2019' : 'chrome80',
            charset: 'utf8',
            legalComments: 'none',
            logLevel: 'warning'
        });
        const a = fs.statSync(path.join(PUBLIC, f)).size;
        const b = fs.statSync(out).size;
        console.log(`${f}: ${a} -> ${b} bytes`);
    }
}

main().catch(err => { console.error(err); process.exit(1); });
