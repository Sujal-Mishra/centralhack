// Packs the full-length animation with sound into one HTML file that needs no server or internet.
//   npm run animation   ->  ../yantra-2027-animation-modern-silver-v2-sound.html
import { build } from 'vite'
import { readFileSync, writeFileSync } from 'node:fs'
const out = await build({ configFile: false, logLevel: 'error', build: { write: false, lib: { entry: 'animation/film.ts', formats: ['iife'], name: 'y' } } })
const js = out[0].output[0].code.replaceAll('</script', '<\\/script')
const still = readFileSync('src/assets/logo-wide.webp', 'base64')
writeFileSync('../yantra-2027-animation-modern-silver-v2-sound.html', `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#050a16">
<title>Yantra 2027 animation with sound</title>
<style>
html, body { height: 100%; margin: 0; overflow: hidden; background: #050a16; }
main { position: relative; height: 100%; height: 100dvh; }
canvas { display: block; width: 100%; height: 100%; touch-action: none; }
.controls { position: absolute; right: calc(16px + env(safe-area-inset-right)); bottom: calc(16px + env(safe-area-inset-bottom)); display: flex; gap: 12px; align-items: center; }
button { min-height: 44px; padding: 0 18px; border: 0; background: none; color: #d3d9e2; font: 600 16px system-ui, sans-serif; cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
.speaker { padding: 0; width: 44px; } .speaker svg { display: block; margin: auto; width: 26px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.speaker .off { display: inline; } .speaker .waves { display: none; } .speaker[aria-pressed=true] .off { display: none; } .speaker[aria-pressed=true] .waves { display: inline; }
p { display: none; } .flat canvas { display: none; } .flat p { display: block; margin: 0; padding: 30vh 6vw; font: 800 9vw/1.05 system-ui, sans-serif; color: #d3d9e2; }
</style>
<noscript><style>canvas, .controls, p { display: none !important; } img { display: block; width: 100%; height: 100%; object-fit: contain; }</style><img alt="Yantra, VIT Central Hack 2027" src="data:image/webp;base64,${still}"></noscript>
<main><canvas role="img" aria-label="Metal letters read Yantra, VIT Central Hack 2027. Ideas worth building. They shatter and rebuild as each word in turn."></canvas><p>YANTRA VIT CENTRAL HACK 2027</p>
<div class="controls"><button class="pause">Pause</button><button class="speaker" aria-label="Turn sound on" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 9h4l5-4v14l-5-4H3z"/><path class="waves" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/><path class="off" d="M16 9.5l5 5M21 9.5l-5 5"/></svg></button></div></main>
<script>${js}</script>
</html>
`)
