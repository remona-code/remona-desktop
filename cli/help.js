// reMona — komut satırı yardım metni (tek kaynak: `remona --help` ile
// `remona help` aynı metni gösterir).
'use strict';

const { MODES } = require('./runtime');

function text() {
  return [
    'reMona — ajan IDE komut satırı (Windows · macOS · Linux)',
    '',
    'Kullanım: remona <komut> [seçenekler]',
    '',
    'Komutlar:',
    '  ask "<görev>"          tek koşu: görevi yap, çık (boru hattına uygun)',
    '  run                    etkileşimli oturum (REPL)',
    '  models [bağlantı]      model listesi   (--refresh ile uçtan çek)',
    '  provider list         bağlantılar',
    '  provider add <ön ayar> bağlantı ekle (ön ayarları listelemek için argümansız çağır)',
    '  provider key <bağlantı> <anahtar>   API anahtarı kaydet (yankısız sorar)',
    '  provider test <bağlantı>            bağlantıyı sına',
    '  provider rm <bağlantı>              bağlantıyı sil (onay ister)',
    '  login [bağlantı]      reMona hesabıyla giriş (sistem tarayıcısında)',
    '  logout [bağlantı]     oturumu kapat',
    '  config [path|all|logs]  veri dizini yolları',
    '  version                sürüm ve platform',
    '  help                   bu metin',
    '',
    'Seçenekler:',
    '  --dir <yol>            çalışma alanı (varsayılan: bulunulan dizin)',
    '  --provider <ad>        bağlantı (kimlik ya da ad; verilmezse ilk etkin coder bağlantısı)',
    '  --model <ad>           model (verilmezse araç çağırabilen ilk model)',
    '  --mode <mod>           izin modu: ' + MODES.join(' | '),
    '  --effort <seviye>      düşünme eforu (low | medium | high — model destekliyorsa)',
    '  --budget <usd>         koşu bütçesi (0 = sınırsız)',
    '  --subagents            alt ajanlara izin ver',
    '  --yes                  soruları/onayları otomatik ver (pipelenmiş çıktı için)',
    '  --json                 olayları JSON satırı olarak yaz (makine okur)',
    '  --no-color             renk kullanma (NO_COLOR da geçerli)',
    '  --quiet                yalnız sonuç',
    '  --verbose              geçidin iç günlüğünü yaz',
    '  --help                 bu metin',
    '',
    'Örnekler:',
    '  remona provider add custom --base-url https://api.example.com/v1 --key sk-...',
    '  remona models custom --refresh',
    '  remona ask "bu projedeki testleri çalıştır ve hataları düzelt" --dir . --mode build',
    '  remona ask "plan çıkar" --mode plan --json',
    '',
    'Ortam değişkenleri:',
    '  REMONA_KEY             provider add/key komutlarında anahtar (kabuk geçmişine yazılmaz)',
    '  REMONA_USER_DATA       veri dizini kökünü değiştirir (test/paralel kurulum)',
    '  NO_COLOR               renkleri kapatır',
  ].join('\n');
}

module.exports = { text };
