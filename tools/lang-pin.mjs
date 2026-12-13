// Arayüz dili sabitleme — yalnız DENETİM kapıları için.
//
// Ürünün varsayılan arayüz dili İngilizce'dir (bkz. docs/I18N.md). Arayüzdeki
// etiketleri iddia eden eski kapılar bu etiketleri KAYNAK DİLDE (Türkçe) bekler;
// dil sabitlenmezse iddialar düşer. Bu modül arayüzü Türkçe'ye sabitler:
// preload.js `REMONA_UI_LANG` değerini renderer'a ipucu olarak verir (motor
// ipucunu kayıtlı tercihten ÖNCE okur), böylece kapı ne beklerse onu görür.
//
// Import edildiği anda etkilidir — Electron alt süreci process.env'i devralır.
// `REMONA_UI_LANG` dışarıdan verilirse ona DOKUNULMAZ (ör. dili İngilizce
// sabitleyip yeni arayüzü sınamak için).
process.env.REMONA_UI_LANG = process.env.REMONA_UI_LANG || 'tr';

export const UI_LANG = process.env.REMONA_UI_LANG;
