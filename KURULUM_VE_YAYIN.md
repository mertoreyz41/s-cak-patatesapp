# Sıcak Patates (BombBomb) — Bulut Derleme ve App Store Kurulum Rehberi

Bu proje **com.mert.bomb1** Bundle ID'si ile Capacitor ve Codemagic bulut derlemesine hazır hale getirildi.

## Yapılan Düzenlemeler
1. **`capacitor.config.json`**: `appId: "com.mert.bomb1"`, `webDir: "public"` ve `server.url: "https://bombbomb-87cd9.web.app"` eklendi.
2. **`.gitignore`**: `node_modules/` ve `__MACOSX/` kalıntılarının GitHub'a yüklenmemesi için eklendi.
3. **`codemagic.yaml`**: Codemagic üzerinde eski Xcode kullanmadan otomatik iOS `.ipa` derlemesi ve TestFlight yüklemesi için yapılandırma eklendi.
4. **`public/index.html`**: iOS tam ekran (`viewport-fit=cover`) ve dokunmatik yakınlaştırma kilidi güncellendi.

## Önemli Sunucu Notu
Bu oyun `server.js` (Express + Socket.io) ve `three` (`/vendor/three`) tabanlı çok oyunculu bir sunucu yapısı kullanır.
- Sunucunuzu (`server.js`) Render, Railway veya VPS üzerine yükleyip aldığınız canlı HTTPS adresini `capacitor.config.json` içindeki `server.url` alanına yazın.
- Eğer `https://bombbomb-87cd9.web.app` sadece statik hosting ise Socket.io sunucusu (`server.js`) burada çalışmaz; Node.js destekli bir sunucu adresi girmeniz gerekir.

## Terminal Komutları
```bash
npm install
npx cap add ios
npx cap sync ios
```
Ardından projeyi GitHub'a gönderip Codemagic üzerinden `ios-capacitor-workflow` akışını başlatabilirsiniz.
