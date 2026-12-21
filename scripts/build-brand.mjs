// 仅重新导出矢量物料时需要 librsvg 的 rsvg-convert。扩展运行和打包不依赖它。
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..', import.meta.url)));
mkdirSync('release', { recursive: true });
const master = 'extension/icons/knock-voice.svg';
const logo = readFileSync(master, 'utf8').split('</title>')[1].split('</svg>')[0];
const render = (file, target, width) => execFileSync('rsvg-convert',
  ['-w', String(width), '-o', target, file]);
for (const size of [16, 32, 48, 128]) {
  render(size === 16 ? 'extension/icons/knock-small.svg' : master, 'extension/icons/knock-' + size + '.png', size);
}
render(master, 'release/avatar-1024.png', 1024);
copyFileSync(master, 'site/assets/knock-voice.svg');
copyFileSync(master, 'release/knock-voice.svg');

const text = (x, y, size, str, fill = '#f5fbff', weight = 700, mono = false) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" font-family="${mono ? 'JetBrains Mono, monospace' : 'Noto Sans SC, PingFang SC, Hiragino Sans GB, sans-serif'}">${str}</text>`;
const mark = (x, y, size) => `<g transform="translate(${x} ${y}) scale(${size/128})">${logo}</g>`;
function save(name, w, h, body) {
  const path = 'release/' + name;
  writeFileSync(path + '.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n${body}\n</svg>\n`);
  render(path + '.svg', path + '.png', w);
}
for (const dark of [true, false]) {
  save('wordmark-on-' + (dark ? 'dark' : 'light'), 700, 170,
    mark(10, 10, 150) + text(195, 98, 94, '拿客声译', dark ? '#f5fbff' : '#071931') +
    text(198, 145, 26, 'KNOCK   READ &amp; TRANSLATE', dark ? '#61eaff' : '#2d52e6', 600, true));
}

// 一组沿音波走向排列的线条，颜色与图标共用。
function wave() {
  const strokes = [];
  for (let i = 0; i < 61; i++) {
    const u = i / 60;
    const x = 660 + i * 10;
    const peak = Math.exp(-((u-.47)**2)/.045);
    const mid = 320 + 53*Math.sin(u*6.28+1.4) - 65*u;
    const height = 6 + (26 + 136*peak) * (.58+.42*Math.cos(22*u+1.8));
    strokes.push(`<path d="M${x} ${(mid-height).toFixed(1)}v${(height*2).toFixed(1)}" opacity="${(.35+peak*.65).toFixed(2)}"/>`);
  }
  return `<g stroke="url(#signal)" stroke-width="5" stroke-linecap="round">${strokes.join('\n')}</g>`;
}
const backing = `<defs>
<radialGradient id="air" cx=".78" cy=".43" r=".63"><stop stop-color="#103969"/><stop offset=".55" stop-color="#091d39"/><stop offset="1" stop-color="#050d19"/></radialGradient>
<linearGradient id="signal" gradientUnits="userSpaceOnUse" x1="0" y1="100" x2="0" y2="465"><stop stop-color="#c4ffff"/><stop offset=".43" stop-color="#46f5ff"/><stop offset="1" stop-color="#2d52e6"/></linearGradient>
</defs><rect x="-50" y="-150" width="1360" height="940" fill="url(#air)"/>`;
const hero = backing + wave() + mark(76, 67, 78) + text(176, 122, 42, '拿客声译') +
  text(72, 284, 86, '让每一段文字') + text(72, 395, 86, '都有声音', '#59edff') +
  text(78, 480, 29, '原文朗读     /     双语对照     /     英语词卡', '#c7d9e9', 500) +
  text(78, 565, 22, 'shengyi.coderknock.com', '#8caecc', 500, true);
save('share', 1200, 630, hero);
copyFileSync('release/share.png', 'site/assets/share.png');
save('repository', 1280, 640, `<g transform="translate(20 5)">${hero}</g>`);
save('store-small', 440, 280, backing + mark(32, 32, 82) + text(135, 89, 43, '拿客声译') +
  text(30, 183, 38, '听原文，看译文', '#59edff') +
  text(33, 235, 20, '网页朗读与双语对照', '#c7d9e9', 500));
save('store-wide', 1400, 560, `<g transform="scale(1.167 .89)">${backing}${wave()}</g>` +
  mark(82, 69, 90) + text(198, 133, 51, '拿客声译') +
  text(78, 322, 94, '听原文，看译文') +
  text(84, 431, 34, '逐句高亮    /    后台预存    /    英语词卡', '#59edff', 500));
