# OpenDeck — Oyun testi geri bildirimleri

## Okunabilirlik ve yerleşim

- [ ] **Kartları büyüt.** Açılış eli (mulligan), oyuncunun eli ve tahtadaki kartlar ekran alanını daha iyi kullansın. 10 kartlık elde de isim, güç ve enderlik birbirinin üstüne binmeden okunabilsin.
- [ ] **Lider panelindeki hizalamayı düzelt.** İki oyuncunun da lider portresi, adı ve yetenek metni ayrı alanlarda kalsın. Uzun Türkçe isimlerle ve tahtada kart varken kontrol et.
- [ ] **Genel arayüz ölçeğini ve metin kontrastını iyileştir.** Maçta sıra kimde, hangi hamle yapılabilir ve skor kaç, ilk bakışta anlaşılsın. Profilde istatistik etiketleri ve maç geçmişi de yakınlaştırma gerektirmesin. Masaüstünde %100 yakınlaştırmada ve yatay mobilde kontrol et.
- [ ] **Maç günlüğü açılır/kapanır olsun ve her maça kapalı başlasın.** Kapalıyken tahtaya daha fazla alan kalsın; açıldığında önceki olaylar okunabilsin.
- [ ] **Emote’ları tahta üzerinde yüzen bir katmanda göster.** Art arda gönderilen tepkiler satırları itmesin, kartları küçültmesin ve hedef seçimine engel olmasın.

## Kart sunumu ve maç temposu

- [ ] **Oynanan kartı kısa süreliğine sağda göster.** Her iki oyuncu da kartın büyük görselini, adını, gücünü, varsa yeteneğini ve alıntısını okuyabilsin. Gwent tarzı bu önizleme tahtayı yeniden boyutlandırmasın ve oyunu durdurmasın.
- [ ] **Kart inceleme penceresi ekle.** Basit tooltip yerine, eldeki veya tahtadaki karta gelince okunaklı bir önizleme; tıklayınca veya dokununca açık kalabilen ayrıntılı bir kart penceresi göster. İncelemek yanlışlıkla kart oynatmasın veya hedef seçmesin.
- [ ] **Efektleri ve animasyonları güçlendir.** Kartın elden çıkışı, tahtaya inişi, yeteneğin hedefe ulaşması ve güç değişimi gözle takip edilebilsin. Art arda gelen etkiler sonucu örtmesin; düşük hareket modunda aynı bilgi okunabilsin.
- [ ] **Başka hamle kalmadığında turu otomatik bitir.** Tek yasal eylem `end_turn` ise insan veya bot için son hamlenin etkisini gösterdikten sonra **1–2 saniye** bekle ve turu bitir. Oynanabilir kart, emir veya lider yeteneği varsa bekle; oyuncu adına pas geçme. Elle tur bitirilirse ya da oyun durumu değişirse bekleyen işlemi iptal et.

## Dil desteği

- [ ] **i18n altyapısı ve Türkçe ekle.** İngilizce ve Türkçe arasında geçiş yapılabilsin ve dil tercihi hatırlansın. Menüleri, maç komutlarını, günlüğü, kart önizlemelerini, hata mesajlarını ve profil istatistiklerini kapsa. Türkçe seçildiğinde aynı ekranda “Your move”, “Strength only” veya “Win rate” gibi İngilizce parçalar kalmasın.
