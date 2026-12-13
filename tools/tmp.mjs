// Check script'lerinin ortak yardımcısı: uygulamanın veri dizininden ayrı,
// çalıştırma sonunda temizlenebilen geçici dizin üretir.
//
// Electron launch() sırasında veri dizinini bu klasöre yönlendirir; bu yüzden
// dizin UYGULAMA KÖKÜNÜN İÇİNDE olmamalıdır (yoksa kaynak ağacına karışır).
// Bu yüzden işletim sisteminin geçici klasörü kullanılır.

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

/**
 * Önekli, benzersiz bir geçici dizin oluşturur ve tam yolunu döndürür.
 * @param {string} prefix Dizin adı öneki (ör. 'remona-boot-check-')
 * @returns {string} Oluşturulan dizinin tam yolu
 */
export function mkdtemp(prefix = 'remona-check-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Elektron'u başlatan kapılar için ortam: ELECTRON_RUN_AS_NODE düşürülür.
 *
 * Neden: DSH / VS Code / başka bir Electron tabanlı terminal bu değişkeni
 * ortama bırakır. Değer 1 iken electron.exe PENCERE AÇMAZ, düz Node gibi
 * çalışır — ipcMain undefined olur ve CDP sayfası hiç doğmaz. Kapı, uygulama
 * kusuru olmayan bir nedenden kırmızıya döner.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function stripRunAsNode(env = process.env) {
  const out = { ...env };
  delete out.ELECTRON_RUN_AS_NODE;
  return out;
}

export default { mkdtemp, stripRunAsNode };
