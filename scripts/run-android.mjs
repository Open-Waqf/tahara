#!/usr/bin/env node
/**
 * run-android.mjs: build the app and open it on an Android phone in one command.
 *
 *   npm run android:run     build, install and open the "Tahara Dev" test app
 *   npm run android:live    the app on the phone loads from this computer and reloads
 *                           every time a file in www/ changes (Ctrl+C to stop)
 *
 * The test app has its own id (org.openwaqf.tahara.dev), name and data, so it installs
 * next to the Play Store app without touching it.
 *
 * Phone: plugged in over USB with USB debugging on (or an emulator). If several are
 * available, `cap run` asks which. Extra args go to `cap run`, for example
 * `npm run android:run -- --target <device id>`.
 *
 * Live mode uses `adb reverse`, so the phone reaches this computer as localhost:3000
 * over the cable: no IP addresses or firewall rules.
 */
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {androidEnv, ensureGradlewExecutable, ROOT, requireDevice} from './android-env.mjs';

const PORT = 3000;
const WWW = path.join(ROOT, 'www');
const live = process.argv.includes('--live');
const capArgs = process.argv.slice(2).filter((a) => a !== '--live');
const env = androidEnv();

function run(cmd, args) {
    const r = spawnSync(cmd, args, {stdio: 'inherit', cwd: ROOT, env});
    if (r.status !== 0) {
        console.error(`\n✖ \`${cmd} ${args.join(' ')}\` failed (see above).`);
        process.exit(1);
    }
}

// Tiny static server for live mode. It adds a reload hook to index.html and tells the page
// to reload whenever anything in www/ changes. Nothing is written to disk. The hook is a
// separate file because the app's security policy (CSP) forbids inline scripts.
function startDevServer() {
    const types = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.ico': 'image/x-icon',
        '.woff2': 'font/woff2',
        '.txt': 'text/plain',
        '.xml': 'application/xml',
    };
    const hookTag = '<script src="/__reload.js"></script>';
    const hookCode = 'new EventSource("/__reload").onmessage = () => location.reload();';
    const clients = new Set();

    const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (urlPath === '/__reload') {
            res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store'});
            res.write(': connected\n\n');
            clients.add(res);
            req.on('close', () => clients.delete(res));
            return;
        }
        if (urlPath === '/__reload.js') {
            res.writeHead(200, {'Content-Type': 'text/javascript', 'Cache-Control': 'no-store'});
            res.end(hookCode);
            return;
        }
        let file = path.join(WWW, urlPath === '/' ? 'index.html' : urlPath);
        if (!file.startsWith(WWW + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            file = path.join(WWW, 'index.html');
        }
        let body = fs.readFileSync(file);
        if (file.endsWith('index.html')) body = body.toString().replace('</body>', `${hookTag}</body>`);
        res.writeHead(200, {
            'Content-Type': types[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': 'no-store',
        });
        res.end(body);
    });

    let timer = null;
    const watcher = fs.watch(WWW, {recursive: true}, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            for (const c of clients) c.write('data: reload\n\n');
        }, 200);
    });

    server.listen(PORT, '127.0.0.1');
    return () => {
        watcher.close();
        for (const c of clients) c.end();
        server.close();
    };
}

function portIsFree() {
    return new Promise((resolve) => {
        const req = http.get({host: '127.0.0.1', port: PORT, path: '/', timeout: 1000}, (res) => {
            res.resume();
            resolve(false);
        });
        req.on('error', () => resolve(true));
        req.on('timeout', () => {
            req.destroy();
            resolve(true);
        });
    });
}

console.log('▶ Building web assets…');
run('npm', ['run', 'build']);
console.log('▶ Syncing Android project…');
run('npx', ['cap', 'sync', 'android']);
ensureGradlewExecutable();
requireDevice(env);

if (!live) {
    run('npx', ['cap', 'run', 'android', '--no-sync', ...capArgs]);
    process.exit(0);
}

// --- Live mode ---
if (!(await portIsFree())) {
    console.error(`\n✖ Port ${PORT} is already in use (is \`npm run dev\` or a test run still going?).`);
    console.error('   Stop it, then run `npm run android:live` again.');
    process.exit(1);
}
const stopServer = startDevServer();
const cssWatcher = spawn(
    'npx',
    ['tailwindcss', '-i', './www/input.css', '-o', './www/compiled.css', '--watch'],
    {cwd: ROOT, stdio: 'ignore'},
);
const jsWatcher = spawn('node', ['scripts/build-js.cjs', '--watch'], {cwd: ROOT, stdio: 'inherit'});

// Ctrl+C reaches `cap run` too: it puts the normal config back, then exits. Wait for that.
process.on('SIGINT', () => {});
const cap = spawn(
    'npx',
    [
        'cap',
        'run',
        'android',
        '--no-sync',
        '--live-reload',
        '--host',
        'localhost',
        '--port',
        String(PORT),
        '--forwardPorts',
        `${PORT}:${PORT}`,
        ...capArgs,
    ],
    {cwd: ROOT, stdio: 'inherit', env},
);

cap.on('exit', (code) => {
    stopServer();
    cssWatcher.kill();
    jsWatcher.kill();
    // 130 = stopped with Ctrl+C, which is the normal way to end a live session.
    if (code !== 0 && code !== null && code !== 130) {
        console.error('\n✖ `cap run --live-reload` failed (see above).');
        process.exit(1);
    }
    // Watch mode writes unminified CSS and JS: put the production build back.
    spawnSync('npm', ['run', 'build'], {cwd: ROOT, stdio: 'ignore'});
    console.log('\n✓ Live session ended. The app on the phone still loads from this computer:');
    console.log('  run `npm run android:run` once to install the normal build again.');
    process.exit(0);
});
