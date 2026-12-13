// Tasarım kapılarının hepsi — tek komut.
//
// Her kapı kendi dosyasında yaşar ve ayrı ayrı da koşulabilir; bu betik yalnız
// onları sırayla çalıştırıp tek bir özet ve tek bir çıkış kodu üretir. Çıkış
// koduna bakmak yeterlidir (CI ve `npm run check:design`).
//
// Neden tek komut: kapılar birbirini tamamlar — `check:tokens` token
// tanımsızlığını, `check:contrast` metin kontrastını, `check:compcontrast`
// bileşen dolgusu üzerindeki metni ve metin dışı sınırları, `check:uibind`
// ölü yüzeyi ve hayalet hedefi, `check:spacing` satır içi ölçüyü ve sınıf
// sözleşmesini, `check:menusem` menü erişilebilirliğini, `check:icons` ikon
// adlarını, `check:tabsem` sekme/ayırıcı ARIA ve klavye sözleşmesini,
// `check:motion` animasyon/geçişlerin hareket azaltma zırhını ve Mermaid
// etkileşim vaadinin (hover yükselmesi + kenar akışı) uygulandığını ölçer.
// Tek tek koşmak birinin atlanmasına yol açıyordu.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

const GATES = [
  ['check:tokens', 'tools/token-check.mjs'],
  ['check:contrast', 'tools/contrast-check.mjs'],
  ['check:compcontrast', 'tools/component-contrast-check.mjs'],
  ['check:stylescale', 'tools/stylescale-check.mjs'],
  ['check:appearance', 'tools/appearance-check.mjs'],
  ['check:cssbalance', 'tools/cssbalance-check.mjs'],
  ['check:uibind', 'tools/uibind-check.mjs'],
  ['check:setnav', 'tools/setnav-check.mjs'],
  ['check:settings', 'tools/settings-check.mjs'],
  ['check:attachui', 'tools/attachui-check.mjs'],
  ['check:spacing', 'tools/spacing-check.mjs'],
  ['check:menusem', 'tools/menusem-check.mjs'],
  ['check:cappalette', 'tools/cappalette-check.mjs'],
  ['check:icons', 'tools/icon-check.mjs'],
  ['check:tabsem', 'tools/tab-contract-check.mjs'],
  ['check:chatsem', 'tools/chat-contract-check.mjs'],
  ['check:turnnav', 'tools/turnnav-check.mjs'],
  ['check:motion', 'tools/motion-check.cjs'],
];

let bad = 0;
for (const [name, file] of GATES) {
  const r = spawnSync(process.execPath, [path.join(process.cwd(), file)], {
    encoding: 'utf8',
  });
  const ok = r.status === 0;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) {
    const lines = `${r.stdout || ''}${r.stderr || ''}`
      .split(/\r?\n/)
      .filter((l) => /FAIL|BAŞARISIZ|HATA|Error/.test(l));
    lines.slice(0, 8).forEach((l) => console.log('      ' + l.trim()));
  }
}

console.log(bad ? `\n${bad} TASARIM KAPISI DÜŞTÜ` : `\nALL ${GATES.length} DESIGN GATES PASS`);
process.exit(bad ? 1 : 0);
