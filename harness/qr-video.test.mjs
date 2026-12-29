import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Script} from 'node:vm';
import {stat} from 'node:fs/promises';

const html = await readFile(new URL('../qr.html', import.meta.url),'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(match => match[1]).filter(Boolean);
const bootScript = scripts.at(-1);

test('La página pública QR conserva el video y lo intenta reproducir automáticamente', () => {
    assert.match(html,/<video[^>]*id="introVideo"[^>]*autoplay[^>]*muted[^>]*playsinline/);
    assert.match(html,/assets\/qr-intro\.mp4/);
    assert.doesNotMatch(html,/qr-intro-av1/);
    assert.match(html,/video\.play\(\)\.then\(beginPlayback\)/);
});

test('El MP4 H.264 optimizado pesa menos de 700 KB para móvil', async () => {
    const video = await stat(new URL('../assets/qr-intro.mp4',import.meta.url));
    assert.ok(video.size < 700 * 1024,`El video pesa ${video.size} bytes`);
});

test('El video lento no se salta antes de iniciar y el buffering pausa el watchdog', () => {
    assert.doesNotMatch(bootScript,/watchPlayback\(\);\s*video\.play/);
    assert.match(bootScript,/video\.addEventListener\('playing', beginPlayback\)/);
    assert.match(bootScript,/video\.addEventListener\('waiting', \(\) => clearTimeout\(playbackTimer\)\)/);
    assert.match(bootScript,/startupTimer = setTimeout\(showPlaybackFallback, 15000\)/);
});

test('Ahorro de datos y Reducir movimiento muestran un botón para reproducir el video manualmente', () => {
    assert.match(html,/id="playIntro" hidden>Reproducir video/);
    assert.match(bootScript,/else video\.poster = 'assets\/qr-intro\.webp'/);
    assert.match(bootScript,/if \(!introSourcesReady\) prepareIntroVideo\(\)/);
    assert.match(bootScript,/video\.play\(\)\.then\(beginPlayback\)\.catch\(showPlaybackFallback\)/);
});

test('El control de audio alterna bocina, etiqueta y estado accesible', () => {
    assert.match(html,/class="sound-waves"/);
    assert.match(html,/class="sound-muted"/);
    assert.match(bootScript,/sound\.setAttribute\('aria-pressed', String\(!video\.muted\)\)/);
    assert.match(bootScript,/sound\.querySelector\('\.sound-waves'\)\.hidden = video\.muted/);
    assert.match(bootScript,/sound\.querySelector\('\.sound-muted'\)\.hidden = !video\.muted/);
});

test('El script de bienvenida conserva sintaxis válida', () => {
    assert.ok(bootScript);
    assert.doesNotThrow(() => new Script(bootScript));
});
