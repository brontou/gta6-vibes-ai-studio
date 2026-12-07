# GTA 6 Vibes AI Studio — طريقة التشغيل على الجهاز ديالك

## المتطلبات
- Node.js 20+ (nodejs.org)
- Python 3 (باش يخدم yt-dlp و Prisma) — اختياري للـ yt-dlp
- FFmpeg (ضروري): windows → https://ffmpeg.org/download.html · mac → `brew install ffmpeg` · linux → `sudo apt install ffmpeg`

## التشغيل

```bash
# 1) فك الضغط ودخل للمجلد
# 2) ركب الحزم
npm install

# 3) قاعدة البيانات
npx prisma db push

# 4) شغّل
npm run dev
```

افتح: http://localhost:3000

## الإعدادات المهمة (داخل الموقع — الإعدادات)
- ربط قناة يوتوب: Client ID / Secret / Refresh Token (OAuth: youtube.upload)
- النشر التلقائي: ON باش AI ينشر Shorts بوحدو بعد التحليل

## ملاحظات
- قاعدة البيانات `db/custom.db` فيها الفيديوهات والـ Shorts تاعك — نسخة احتياطية ديالها مع المحتوى
- `upload/cookies.txt` فيه تسجيلات يوتوب — ⚠️ حساس، تستعملو غير نتا (yt-dlp --cookies)
- تحميل فيديو من يوتوب: من جهازك بـ `yt-dlp` حيت السيرفرات السحابية محجوبة بـ PO Token:
  `yt-dlp -f "bv*[height<=1080]+ba/b" --merge-output-format mp4 "URL"`
- حصة يوتوب المجانية: ~6 فيديوهات نشر فاليوم حتى تعمل "Publier l'application"

## الجودة
- المخرجات: 1080×1920 (Shorts عمودي)، H.264 + AAC، علامة مائية، faststart
