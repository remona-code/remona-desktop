// package.json'daki tüm check:* betiklerini sırayla koşup özet çıkarır.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const names = Object.keys(pkg.scripts).filter((k) => k.startsWith('check:'));
const only = process.argv.slice(2);
const list = only.length ? names.filter((n) => only.includes(n.replace('check:', ''))) : names;

const isWin = process.platform === 'win32';
const execPath = isWin ? process.env.ComSpec || 'cmd.exe' : process.execPath;

let pass = 0;
const failed = [];
for (let idx = 0; idx < list.length; idx++) {
  const name = list[idx];
  const cmd = pkg.scripts[name];
  // Windows'ta betikleri cmd.exe üzerinden koş (çift tırnak + argüman sözleşmesi
  // package.json ile aynı kalır). Electron/CDP denetimleri kendi süreç ağacını
  // kapatmayı bitiremeden dönebiliyor; sıradaki denetimin CDP portunu tutmasın
  // diye aralara 2 sn nefes konulur. YALNIZCA kendi sürecimiz için — dışarıdaki
  // kullanıcı pencerelerine dokunulmaz.
  const r = spawnSync(execPath, isWin ? ['/d', '/s', '/c', cmd] : cmd.replace(/^node /, '').split(' '), {
    encoding: 'utf8',
    timeout: 900000,
    cwd: process.cwd(),
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const ok = r.status === 0;
  const m = out.match(/(\d+)\/(\d+)\s*geçti/);
  const tally = m ? `${m[1]}/${m[2]}` : '';
  if (ok) pass++;
  else failed.push(name);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(18)} ${tally}  (${(out.match(/^FAIL.*$/gm) || []).slice(0, 3).join(' | ')})`);

  if (idx < list.length - 1 && isWin) {
    const sleep = spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 2'], { encoding: 'utf8' });
    void sleep;
  }
}
console.log('\n=== ' + pass + '/' + list.length + ' denetim geçti ===');
if (failed.length) console.log('başarısız:', failed.join(', '));
