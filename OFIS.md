# Ajan Ofisi — Yönetim Notu

Bu dosya ofisi yönetenler içindir. Çalışanlar okumaz: onların iş tanımı kendi klasörlerindeki `GEMINI.md` dosyasıdır.
(Bu dosyanın adı bilerek `GEMINI.md` veya `AGENTS.md` değil; yoksa üst klasör olarak her çalışanın bağlamına girer ve token yakar.)

## Yapı

```
ajan-ofisi/
├── ofis.config.json     çalışanlar, ekipler, modeller, araç izinleri
├── server.js            çalışanları çalıştıran yerel sunucu (yalnızca 127.0.0.1)
├── public/              panel (tarayıcıda açılır); office3d.js = izometrik 3D ofis (kütüphanesiz, CSS 3D)
├── calisanlar/<id>/     her çalışan bir klasör; içinde GEMINI.md = iş tanımı
├── projeler/<proje>/    çalışanların ürettiği ortak proje çıktıları
├── veri/                görev geçmişi ve token kullanımı
└── baslat.bat           ofisi başlatır
```

## Nasıl çalışır

1. Panelden bir cümle yazılır. "Genel müdür karar versin" seçiliyse önce genel müdür (yalnızca plan çıkaran bir Google Antigravity ACP çağrısı) işi çalışanlara böler.
2. Bir çalışan seçilirse genel müdür atlanır ve görev doğrudan o çalışana gider.
3. Her çalışan görevi kendi klasöründe, yeni bir Antigravity ACP oturumunda yapar (`agy acp --stdio`). Çalışanlar birbirleriyle konuşmaz; zincirde önceki çalışanın kısa raporu sonrakine görev metniyle geçer.
4. Ortak proje dosyaları `projeler/<proje>/` altına yazılır. API sözleşmesi `SOZLESME.md` dosyasında tutulur.
5. Token her çalışan için ayrı sayılır; ofis boştayken token harcamaz.

## Kadro (27 ajan + genel müdür, 10 oda)

Her ekipte 3 kişi var: 2 uzman ve 1 "baştan sona" ajanı (⭐). Ajan, `calisanlar/<id>/GEMINI.md` (veya `AGENTS.md`) ile tanımlıdır; baştan sona ajanları `ofis.config.json` içinde `"tek": true` ile işaretlidir.

| Oda | Uzmanlar | Baştan sona (⭐) |
|---|---|---|
| Yönetim | Genel Müdür | |
| Araştırma | Pazar Araştırmacısı, Teknik Araştırmacı | Baş Araştırmacı |
| Tasarım | UI/UX Tasarımcı, Grafik Tasarımcı | Ürün Tasarımcısı |
| Web | Web Tasarımcı, Frontend Geliştirici | Full-Stack Web Geliştirici |
| Mobil | Mobil Geliştirici, Mobil Uygulama Mühendisi | Full-Stack Mobil Geliştirici |
| Backend | Backend Geliştirici, Veritabanı Mühendisi | Full-Stack Backend Mühendisi |
| Sunucu & API | Sunucu & DevOps Mühendisi, API Mühendisi | Platform Mühendisi |
| Yapay Zekâ | Yapay Zekâ Mühendisi, Makine Öğrenmesi Mühendisi | Uçtan Uca Yapay Zekâ Mühendisi |
| Oyun Programlama | Oyun Programcısı, Oyun Motoru & Grafik Programcısı | Solo Oyun Geliştirici |
| Oyun Karakter & Sanat | Karakter Sanatçısı, Animasyon & Varlık Sanatçısı | Sanat Yönetmeni |

**İş paylaşımı (token tasarrufu):** Genel müdür küçük ve orta işleri TEK ADIMDA ilgili ekibin baştan sona ajanına verir. Böylece çalışanlar arası devir ve tekrar okuma olmaz. Uzmanlara bölme yalnızca iş gerçekten büyükse ya da derin uzmanlık gerekiyorsa yapılır. Kuralı değiştirmek için `server.js` içindeki `ceoPrompt` fonksiyonuna bak.

**Alt ajanlar:** Her ajan büyük ve parçalanabilir işlerde `invoke_subagent` aracıyla yardımcı (alt ajan) açabilir. Açıldığında masasının arkasında küçük yardımcı karakterler çalışır, ajanın balonunda 🤖×N yazar. Kapatmak için `ofis.config.json` içindeki `varsayilan.araclar` listesinden `invoke_subagent`'ı çıkar.

**Ofis düzeni:** Genel müdür odası haritanın tam ortasında (dört kenarında kapı). Takım odaları etrafında geniş koridorlarla dizilir; her odada ortada yuvarlak bir masa var ve ajanlar masanın başında birbirine bakarak oturur. Yerleşim öyle ki kimse müdür odasına sırtını dönmez. Müdür odasının solunda çay-kahve alanı, sağında TV'li dinlenme alanı var. Boş kalan son oda toplantı odasıdır; panelden yeni ekip eklenirse o yuvayı yeni ekip alır.

## Panelde neler var

- **3D ofis:** Herkes kendi masasında oturur. Görev gelince çalışan genel müdürün masasına gidip görevi alır, masasına döner; iş ancak oturunca başlar (panel açık değilse beklemeden başlar). Kamera: tekerlek yakınlaştırır, sürükle kaydırır, sağ tuşla sürükle döndürür/eğer, Q/E 90° döndürür, WASD/oklar gezdirir, Home sığdırır.
- **Ajanlar sekmesi → sohbet:** Bir ajana tıklayınca Antigravity panelindeki gibi konuşursun; yanıt akarak gelir. Ajan bu bilgisayarda izninle çalışır: düzenlemeler ofis/ekli proje klasörlerinde otomatik kabul edilir, diğer komutlar ve klasör dışı yazmalar için panelde izin kartı çıkar (İzin ver / Bu oturumda hep izin ver / Reddet). Her ajanın sohbeti kendi oturumudur ve `veri/sohbet/` altında saklanır.
- **Görevler sohbette de görünür:** Panelden verilen görev, ilgili ajanın sohbetinde canlı akar: görev kartı, her araç çağrısı (dosya okuma/yazma, komut, arama; tıklayınca girdi ve çıktısı), ajanın yazdıkları ve bitiş özeti (süre, token). Görev bitince ajanın oturumu sohbete bağlanır; "şunu neden yaptın, devam et" yazınca yaptığı işi hatırlar. Sohbet başlığında görev sürerken "■ Görevi durdur" düğmesi çıkar. Genel müdürün sohbetinde plan kartı ve adımların özeti görünür.
- **Görev sürerken sohbet:** Ajan görevdeyken ona yazdığın mesaj sıraya girip beklemez. "Ne durumdasın, ne kadar kaldı?" gibi sorulara ajanın şu ana kadarki kayıtlarına bakan kısa ve hızlı bir Gemini çağrısı birkaç saniyede yanıt verir (⚡ işaretli, görevi bölmez, çok az token harcar). "Şunu da yap" gibi yeni iş isteklerini ajan "görev bitince yapacağım" diye onaylar ve istek görev bitince çalışır.
- **Genel müdür sohbeti:** Planlar, danışmanlık yapar; "ekibe ver" dersen bir görev önerisi kartı çıkarır, sen onaylayınca başlar.
- **Yeni ajan / yeni masa / yeni ekip:** Ajanlar sekmesindeki "＋ Yeni ajan ekle". Ajan `calisanlar/<id>/GEMINI.md` ile oluşur; liste `veri/ofis-ek.json` içinde tutulur. Panelden eklenen ajanlar sohbet ekranındaki "Kaldır" ile silinir (klasörü silinmez).
- **Projeler:** Görev kutusundaki "Proje" seçimi ve ＋ düğmesi. Ekli klasörler `veri/projeler.json` içindedir; yalnızca sen ekleyince çalışanlar erişir.
- **Modeller:** Her ajanın modeli `agy models` üzerinden dinamik olarak yüklenir (Gemini 4 Hydrogen, Carbon, Neon, Orchestrator vb.) ve Ajanlar listesinde renkli rozetle görünür. Tek ajanı değiştirmek için sohbetini açıp üstteki model kutusunu kullan; hepsini birden değiştirmek için Ajanlar sekmesinin üstündeki "Tüm ajanları şu modele ayarla" kutusu var. Ayarlar `veri/modeller.json` içinde saklanır, sunucuyu yeniden başlatmak gerekmez; değişiklik bir sonraki görevde/mesajda geçerli olur. Ayarlanmamış ajan `ofis.config.json` içindeki `varsayilan.model` değerini (`gemini-4-hydrogen-high`) kullanır.
- **Bildirimler:** Görev/sohbet bitince ya da izin gerekince karakterin üstünde kutu çıkar, tarayıcı bildirimi gelir (üstteki 🔔 düğmesiyle aç) ve ses çalar. Kutuya tıklayınca ilgili rapor ya da sohbet açılır.

## Ortam değişkenleri (isteğe bağlı)

- `OFIS_PORT`: portu değiştirir (varsayılan 4747).
- `OFIS_VERI`: veri klasörünü değiştirir. İkinci bir örneği denemek için başka port ve başka veri klasörüyle başlat; aynı veri klasörünü iki sunucu paylaşmasın.
- `AGY_PATH`: `agy` / `agy.exe` yolu.

## Yeni çalışan eklemek (elle)

1. `calisanlar/<id>/GEMINI.md` yaz (60 satırı geçirme).
2. `ofis.config.json` içindeki `calisanlar` listesine ekle: `id`, `rol`, `ekip`, `aciklama`, `araclar`, `gorunum`.
3. Sunucuyu yeniden başlat.

## Güvenlik

- Sunucu yalnızca bu bilgisayardan erişilebilir ve başka sitelerden gelen istekleri reddeder.
- `run_command` hiçbir çalışana genel olarak verilmez; yalnızca `node`, `npm`, `npx`, `python` gibi dar komut önekleri açıktır. Bu komutlar kod çalıştırabilir, yani yetki hâlâ güçlüdür: izin listesini `ofis.config.json` içinden daraltabilirsin.
- Çalışanlara yayınlama, mesaj gönderme, ödeme, canlı veritabanı ve dosya silme yasaktır (kurallar her göreve otomatik eklenir).
- Gerçek para, sipariş veya müşteri verisiyle çalışan klasörleri `yasakKlasorler` listesine yaz.
