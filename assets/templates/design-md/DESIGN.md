---
version: alpha
name: Proje-tasarim-sistemi
description: "Bu projenin tek görsel dili: nötr mürekkep, tek vurgu rengi, hairline yükselti ve sakin boşluk merdiveni. Ajan önce buradaki token'ları okur; çelişki varsa bu belge kazanır."

# ── TOKEN'LAR ────────────────────────────────────────────────────────────────
# Her değer tek yerde yaşar. Bileşenler buraya `{colors.x}` biçimiyle BAŞVURUR,
# ham değer yazmaz. Bir rengi değiştirmek istiyorsan burayı değiştir — bileşeni
# değil.

colors:
  primary: "#2563eb"
  primary-hover: "#1d4ed8"
  on-primary: "#ffffff"
  ink: "#0f172a"
  ink-muted: "#475569"
  ink-subtle: "#64748b"
  canvas: "#ffffff"
  surface-1: "#f8fafc"
  surface-2: "#f1f5f9"
  hairline: "#e2e8f0"
  hairline-strong: "#cbd5e1"
  semantic-success: "#16a34a"
  semantic-warn: "#d97706"
  semantic-danger: "#dc2626"

typography:
  display-lg:
    fontFamily: Inter, system-ui, sans-serif
    fontSize: 44px
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: -1.2px
  display-md:
    fontFamily: Inter, system-ui, sans-serif
    fontSize: 32px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: -0.6px
  card-title:
    fontFamily: Inter, system-ui, sans-serif
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.2px
  body:
    fontFamily: Inter, system-ui, sans-serif
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0
  body-sm:
    fontFamily: Inter, system-ui, sans-serif
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  button:
    fontFamily: Inter, system-ui, sans-serif
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: 0
  mono:
    fontFamily: ui-monospace, SFMono-Regular, Consolas, monospace
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: 0

spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 24px
  xl: 32px
  xxl: 48px
  section: 80px

rounded:
  sm: 6px
  md: 10px
  lg: 16px
  pill: 999px

components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 9px 16px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 9px 16px
  button-secondary:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    borderColor: "{colors.hairline-strong}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 9px 16px
  card:
    backgroundColor: "{colors.surface-1}"
    textColor: "{colors.ink}"
    borderColor: "{colors.hairline}"
    rounded: "{rounded.lg}"
    padding: 24px
  card-title:
    textColor: "{colors.ink}"
    typography: "{typography.card-title}"
  field:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    borderColor: "{colors.hairline-strong}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: 10px 12px
  badge:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.ink-muted}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.pill}"
    padding: 3px 10px
  nav-link:
    textColor: "{colors.ink-muted}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: 6px 10px
---

# Proje Tasarım Sistemi

Bu belge **nasıl görünmesi gerektiğini** söyler. `AGENTS.md` **nasıl inşa
edileceğini** söyler; ikisi çelişirse görsel kararlarda bu belge geçerlidir.

## Overview

Sakin, nötr bir ürün arayüzü. Mürekkep koyu, zemin neredeyse beyaz; renk
neredeyse tamamen vurguya ayrılmış. Yükselti gölgeyle değil **hairline çerçeve
ve zemin tonu** ile anlatılır. Sayfa ritmi geniş boşluğa dayanır; kart yığmak
yerine bölüm başına tek bir fikir.

## Colors

- **ink** metin, **ink-muted** ikincil metin, **ink-subtle** yalnız etiket.
- **primary** yalnız birincil eylem, odak halkası ve bağlantı vurgusu.
  Dekorasyon için kullanılmaz.
- **surface-1 / surface-2** yükseltiyi anlatır; kart zemini `surface-1`.
- **semantic-*** yalnız durum bildirir (başarı/uyarı/hata), marka rengi değildir.
- Siyah yerine **ink**, beyaz yerine **canvas** kullan (karanlık tema eklenirse
  tek yerden döner).

## Typography

Inter; başlıklarda negatif tracking (`display-lg` −1.2px), gövdede 1.6 satır
yüksekliği. Gövde metni asla 15px'in altına inmez. Kod `mono`. Ağırlık
merdiveni üç kademe: 400 gövde, 500 eylem, 600 başlık — 700 kullanılmaz.

## Layout

En fazla **1120px** içerik genişliği, yanlarda 24px güvenli boşluk. Bölüm
dikey ritmi `spacing.section` (80px); kart içi `lg` (24px). 12 kolon, 24px
oluk. Tek bir hizalama ekseni seç ve bütün bölümlerde ona bağlı kal.

## Elevation & Depth

**Gölge yok.** Yükselti üç kademede: `canvas` → `surface-1` → `surface-2`,
her kademe 1px `hairline` çerçeveyle. Modal gibi gerçekten kopması gereken tek
yüzeyde `0 8px 24px rgba(15,23,42,.12)` kullanılabilir; liste/kart için asla.

## Shapes

Kart `rounded.lg` (16px), düğme ve alan `rounded.md` (10px), küçük denetimler
`rounded.sm` (6px), rozet `pill`. Aynı yüzeyde iki farklı yarıçap kullanma.

## Components

`components:` altındaki kayıtlar **tek doğru** durumdur. Yeni bir görsel yüzey
gerekiyorsa önce buradan seç; gerçekten yoksa yeni kayıt **ekle** ve bu bölüme
bir satır yaz. Var olan bir bileşeni satır içi stille yeniden icat etme.

## Do's and Don'ts

**Yap:**
- Renk, boşluk, yarıçap için yalnız token kullan (`var(--…)` ya da Tailwind
  teması); ham hex/px yazma.
- Yeni bölüme başlarken önce hangi yüzeyde durduğuna karar ver.
- Boşluğu artırarak nefes ver; çerçeve ekleyerek değil.
- İkon gerekiyorsa mevcut setten seç, yeni ikon çizme.

**Yapma:**
- `primary` rengini dekorasyon, arka plan veya gradyan için kullanma.
- Yeni gölge, yeni yarıçap, yeni punto icat etme.
- Üçüncü bir yazı tipi ailesi ekleme.
- Boş durumu atlama; her liste ve kart için boş hâli de tasarla.

## Responsive Behavior

720px altında tek kolon; boşluk merdiveni bir kademe küçülür (`section` → `xxl`),
tipografi ölçeği `display-lg` → `display-md`. Dokunma hedefleri en az 44px.
Yatay kaydırma hiçbir genişlikte oluşmamalı.

## Iteration Guide

1. **Tek seferde tek bileşen.** Aynı turda hem yerleşimi hem tipografiyi
   değiştirme; hangi değişikliğin neyi bozduğu görülemez olur.
2. **Yeni yüzey icat etme, mevcut merdivenden seç.** `canvas` → `surface-1` →
   `surface-2` dışında bir zemin açma.
3. **Bileşeni `components:` adıyla an.** "Buton" değil `button-primary`;
   böylece aynı şeyden bahsettiğimiz kanıtlanabilir olur.
4. **Değişiklikten sonra kendine bak.** `design_preview` ile render et;
   yerleşim, boşluk ve hizalamayı gözle doğrula. Görmeden "oldu" deme.
5. **Sistemi genişletirken geriye dönük bozma.** Yeni token eklemek serbest;
   var olan token'ın DEĞERİNİ değiştirmek bütün yüzeyleri gezer — bilinçli yap.
6. Bu belgeye aykırı bir istek geldiyse **önce sor**: belge mi güncellenecek,
   istek mi değişecek.

## Known Gaps

- **Karanlık tema** henüz tanımlı değil. Eklenirse `colors` bloğu ikinci bir
  tema katmanı ister; bugün karanlık yüzey uydurma.
- **Form doğrulama** durumları (hata metni, kenarlık rengi, ikon) ölçülmedi.
  Gerektiğinde `semantic-danger` ile tutarlı bir durum ekle ve buraya yaz.
- **Yükleme/iskelet** durumları tanımsız; `surface-2` üzerinde nötr bir
  iskelet kabul edilebilir, ama parıltı animasyonu ekleme.
- **İkon seti** seçilmedi. Seçildiğinde buraya yaz — karışık set kullanma.
- Bu belge bir **başlangıç şablonudur**: proje olgunlaştıkça buradaki boşluklar
  doldurulmalı, uydurulmamalı.
