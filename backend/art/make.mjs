// Draws the two built-in certificate backgrounds: node backend/art/make.mjs   (needs Google Chrome)
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url)), src = join(here, '../../frontend/src'), tmp = mkdtempSync(join(tmpdir(), 'cert-'))
const data = (type, path) => `data:${type};base64,${readFileSync(path).toString('base64')}`, font = (n) => data('font/ttf', join(here, `../fonts/${n}.ttf`))
const path = readFileSync(join(src, 'Logo.tsx'), 'utf8').match(/ d="([^"]+)"/)[1]
const page = (title, line) => `<!doctype html><style>
@font-face{font-family:P;src:url(${font('playfair-rb')})} @font-face{font-family:M;src:url(${font('montserrat-r')})} @font-face{font-family:MB;src:url(${font('montserrat-rb')})}
*{box-sizing:border-box;margin:0} body{width:2339px;height:1654px;position:relative;overflow:hidden;background:linear-gradient(150deg,#fff 30%,#eef1f6 60%,#fbfcfe);color:#141a26;font-family:M;text-align:center}
svg.back{position:absolute;inset:0} .frame{position:absolute;inset:54px;border:3px solid #8e9aac} .frame::after{content:'';position:absolute;inset:12px;border:1px solid #c5cdd9}
.top{position:absolute;top:128px;left:170px;right:170px;display:flex;justify-content:space-between;align-items:center} .top svg{height:104px;fill:url(#s)} .vit{background:#0b1424;padding:26px 40px;clip-path:polygon(0 0,100% 0,calc(100% - 22px) 100%,22px 100%)} .vit img{height:92px;display:block}
h1{position:absolute;top:322px;width:100%;font:112px P;letter-spacing:2px} .to{position:absolute;top:556px;width:100%;font-size:42px;color:#3a4354} .rule{position:absolute;left:50%;top:482px;width:420px;height:12px;margin-left:-210px;background:linear-gradient(90deg,transparent,#8e9aac 20%,#dfe5ed 50%,#8e9aac 80%,transparent);clip-path:polygon(0 45%,46% 45%,50% 0,54% 45%,100% 45%,100% 55%,54% 55%,50% 100%,46% 55%,0 55%)}
.sign{position:absolute;bottom:150px;width:560px;border-top:2px solid #3a4354;padding-top:16px;font:32px MB} .sign span{display:block;font:27px M;color:#3a4354;margin-top:4px}</style>
<svg class="back" width="2339" height="1654"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4b586d"/><stop offset=".48" stop-color="#1a2436"/><stop offset=".52" stop-color="#5d6b82"/><stop offset="1" stop-color="#1a2436"/></linearGradient><linearGradient id="m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef2f7"/><stop offset=".5" stop-color="#8d99ab"/><stop offset="1" stop-color="#dfe5ed"/></linearGradient></defs>
<g fill="none" stroke="#eaeef4" stroke-width="3"><ellipse cx="1170" cy="860" rx="1050" ry="330" transform="rotate(-18 1170 860)"/><ellipse cx="1170" cy="860" rx="980" ry="290" transform="rotate(-18 1170 860)"/></g>
<path d="M0 1654V1290L230 1654Z" fill="#0b1424"/><path d="M0 1250V1200L288 1654H256Z" fill="url(#m)"/><path d="M2339 0V364L2109 0Z" fill="#0b1424"/><path d="M2339 404V454L2051 0H2083Z" fill="url(#m)"/></svg>
<div class="frame"></div><div class="top"><svg viewBox="0 0 75 12.6"><path fill-rule="evenodd" d="${path}"/></svg><div class="vit"><img src="${data('image/webp', join(src, 'assets/vit-1400.webp'))}"></div></div>
<h1>${title}</h1><div class="rule"></div><p class="to">${line}</p>
<div class="sign" style="left:210px">Signature<span>Director, Students Welfare</span></div><div class="sign" style="right:210px">Signature<span>Convener, Yantra Central Hack 2027</span></div>`
for (const [name, title, line] of [['participation', 'Certificate of Participation', 'This is to certify that'], ['winner', 'Certificate of Achievement', 'This is proudly presented to']]) {
  const html = join(tmp, name + '.html'), png = join(tmp, name + '.png'); writeFileSync(html, page(title, line))
  execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--user-data-dir=${join(tmp, 'c')}`, '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=2339,1654', '--virtual-time-budget=3000', `--screenshot=${png}`, `file://${html}`], { stdio: 'ignore' })
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88', png, '--out', join(here, name + '.jpg')], { stdio: 'ignore' })
}
