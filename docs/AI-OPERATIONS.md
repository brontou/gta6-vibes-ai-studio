# AI-OPERATIONS — كفاش الـAI كيخدم فالمشروع (أواخر تحديث: 2026-12-11)

هاد الوثيقة كتشرح كيفاش الذكاء الاصطناعي خدام فـ **GTA 6 Vibes AI Studio** — التدفق كامل من القنص حتى النشر.

## 1. البنية العامة

- **الكود**: Next.js (App Router) + Prisma + SQLite (`db/custom.db`) + bun/npx
- **السيرفر الخادم**: نسخة `/home/z/build-run` على port 3000. أي تعديل فـ `/home/z/my-project/src/` خاصو يتزامن:
  ```bash
  rsync -a /home/z/my-project/src/ /home/z/build-run/src/
  ```
- **تشغيل السيرفر**: `bash /home/z/my-project/scripts/start-server.sh` (سكريبت ذكي كيتصرف واش خدام ولا لا)
- **قواعد البيانات**: من غير sqlite3 CLI — دير `python3 -c "import sqlite3; c=sqlite3.connect('/home/z/my-project/db/custom.db'); ..."`
- **الجداول الرئيسية**: `Video, Candidate, Clip, Job, HuntRun, RomanceClip, RomanceRun, TipsRun, TipsClip, Setting`

## 2. الـ Pipelines (قنص → تحليل → تقطيع → ميتاداتا → نشر)

### القنص (Hunter)
- API: `POST /api/hunter {"action":"hunt-now"}` (busy-guarded: إلا كاينة دورة خدامة كيرفض)
- كيبحث Kick/Twitch (channels: `yassplaystv`) عبر `yt-dlp` + `curl_cffi` (impersonate chrome)
- بعد التحميل كيدير handoff لـ pipeline job: **Cut** (ffmpeg عمودي 1080×1920) → تحليل GLM Vision على frames → ميتاداتا عربية → نشر أوتوماتيكي (`hunterAutoPublish=true`)

### التقطيع العمودي
- `src/lib/ffmpeg.ts`: كيحول اللقطات لـ vertical 1080×1920 بالـ crop/drawtext
- كل كليب كيتخزن فـ `storage/clips/<videoId>_<startSec>s.mp4`

### الميتاداتا (العناوين)
- `src/lib/glm.ts`: `generateMetadata()` + `generateRomanceMetadata()` — كيصيفطو system prompt بالدارجة + **دروس متعلمة** (شوف §3) لـ GLM (`glmTextModel`)
- `src/lib/titleLint.ts`: `lintTitle()` + `clampTitle()` — فلترة أخيرة (بلا حشو، طول ≤100 حرف)
- Boost: `POST /api/clips/{id}/boost {"force":true}` — كيعاود يولد العنوان + hashtags + virality score
- ⚠️ دير دايما hashtags ≤ 12 قبل النشر (يوتيوب كيتجاهل الكل إلا فاتو 60)

### النشر
- `POST /api/clips/{id}/publish` — duplicate-guard (نفس الفيديو ±3 ثواني)، `enrichForPublish()` قبل الرفع
- OAuth: `ytConnected(settings)` — Client ID/Secret/Refresh Token فـ .env

## 3. محرك التعلم (REA + GLM) — "مهارة وتعلم"

- **REA** (`rea-agents` v7.1.0): `src/lib/rea.ts` → `reaCapturePage(url)` كيصور أي صفحة (chromium: `/home/z/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome`) ويجيب DOM/a11y/screenshot/console
- **منهج**: `src/lib/learning.ts` — 9 مواضيع (hooks, retention, storytelling, packaging, consistency, algorithm, copywriting, analytics, mindset)
- **التدفق**: `web_search` → REA capture (fallback: z-ai `page_reader`) → GLM distill (دروس بالدارجة + howToApply + quality 1-5) → `data/learning/notes.json` → إعادة تجميع `skills/creator-learning/SKILL.md`
- **الربط بالمولّد**: `src/lib/lessons.ts` → `buildLessonsPromptBlock()` كيحقن أفضل 8 قواعد + ذهبيات ⭐5 فـ system prompts ديال العناوين (degrade gracefully: بلا دروس = بلا block)
- **API**: `POST /api/learning {"action":"research"|"research-all"|"digest"|"note"|"delete-note"}`
- **الواجهة**: `/learning` — إحصائيات، شبكة المواضيع، عارض SKILL.md، بنك الدروس
- الحالة الحالية: **60+ درس من 18+ مصدر، تغطية 9/9 مواضيع**

## 4. الـ Cron Jobs (المجدول)

- **تعلم يومي 10:00** (job 571245): research-all أو research على أضعف موضوع
- **قنص رومانسي ×3/نهار 10:30/17:30/23:30** (job 567440): Kick+Twitch رومانسي، نشر أوتوماتيكي score≥80
- **قنص رومانسي + TIPS** (job 567393): نفس التوقيت
- ⚠️ **قاعدة حرجة**: `one_time` expr كيتفسر كـ **ثواني epoch** ماشي ميلي-ثواني — دير epoch بالثواني أو `hh:mm:ss` مباشرة

## 5. الأوامر الحرجة

```bash
# تزامن الكود
rsync -a /home/z/my-project/src/ /home/z/build-run/src/

# سيرفر
bash /home/z/my-project/scripts/start-server.sh

# بعد أي sandbox جديد
pip install -q yt-dlp curl_cffi bgutil-ytdlp-pot-provider  # فـ /home/z/.venv

# نشر يدوي
curl -X POST localhost:3000/api/clips/{id}/publish

# tick للجدولة الداخلية
curl -X POST localhost:3000/api/scheduler -H 'Content-Type: application/json' -d '{"action":"tick"}'
```

## 6. القواعد المتعلمة المطبقة دايما (من المكتبة)

1. هوك عربي بالفجوة (سؤال/تويست) + hook إنجليزي قصار: `عربي؟ 😱 | English Hook`
2. رقم أو فعل حسي بدل صفات غامضة
3. عنوان واحد فكرة، بلا حشو
4. قصة: بداية → توتر → payoff
5. عناوين الرومانسي: فضول + إحساس ("علاش خلاتو يهرب؟")
6. hashtags محدودة (≤12) وموضعية

## 7. سياسة الهاشتاغات (مهمة)

- **يوتيوب قاعدة صارمة**: أكثر من 60 هاشتاغ فالوصف = يوتيوب كيتجاهلهم **الكل**. الفعلي الأقصى = 60.
- الظام الحالي: الوصف كياخد **أول 60** من pool كامل (1100+ هاشتاغ محفوظ فـDB لـTikTok/Reels/X) + **30 keyword** فالـtags field.
- يوتيوب كيبين غير أول 3 هاشتاغات فوق العنوان — حط الأقوى فالرأس (كودر pool بالفعل هكذا).
- تعديل فيديو منشور (description) كيتطلب صلاحية `youtube.force-ssl` — الـtoken الحالي عندو غير `youtube.upload`.
- **Ko-fi** رابط الدعم `https://ko-fi.com/brontou` كيتضاف أوتوماتيكياً فوصف كل منصة: YouTube Shorts، Instagram Reels، TikTok، Facebook (KOFI_LINE فـ boost.ts).

## 8. دروس 13 ديسمبر 2026 (قنص ليلي)

- **قراءة تقدم الـpipeline**: RomanceRun/TipsRun rows كيبقاو `processing` فدورات «بلا محتوى» — راه غير كواجهة. التقدم والنتيجة الحقيقية فجدول **Job** (stage/progress/message). علاش: كودر الـrun row كيتحدث فقط فنقاط محددة؛ الـJob كيتحدث فكل خطوة. قبل أي reset، قرا Job ديال نفس الدورة.
- **كوتا YouTube اليومية**: كل رفع = ~1600 وحدة من 10,000/نهار (Data API default) ⇒ **~6 رفعات/نهار بالضبط**. عند `uploadLimitExceeded (400)`: حبس النشر، جداول reset فـ~09:00 باريس (منتصف الليل Pacific). برمجة النشر المؤجل بـone_time cron.
- **ردم لا نهائي عند ENOSPC**: تحميلات TIPS/Romance كيعاودو بلا حد حتى عمران الديسك. الحل: نظف storage/tmp (كاين فيه GBات من دورات قديمة)، reset الدورة، عاود.
- **ffprobe على mpegts كامل/ناقص**: duration كيبان خايب (2094s لـVOD ديال 900s) — تحقق من آخر pts_time بـ`-read_intervals` باش تعرف الثواني المتوفرة فعلا.
- **df ماكيصدقش فالساندبوكس (overlay quota)**: الكتابة الحقيقية تُختبر بـdd chunks (150MB×N). نظف: `.cache/puppeteer`، `.cache/ms-playwright/chromium-*` (الـpipeline ماكيستعملهمش)، `pip cache purge`، `storage/tmp/youtube/*`.
- **boost قبل النشر**: `POST /api/clips/{id}/boost` بـ`{"force":true}` كيتسلط الوصف الكامل (CTA + Ko-fi + أول 60 هاشتاغ) فالـDB — بلا force، كليب عنده meta قوية كيرجع package بلا تسجيل، والنشر كياخد الوصف القديم بلا Ko-fi.
- **dedup القنص**: كيقارن sourceUrl مع جدول Video — باش VOD ماجد يتعاود (حتى اللي فشل)، خلي الصف وحدو ومسح غير الملف.
- **إعادة قطع كليبات مفقودة**: الساندبوكس كيقدر يمسح storage/clips — كاين `scripts/recut_clips.py`: تحمل الـVOD بالـsourceUrl، قطع بالتوقيتات المسجلة (startSec/endSec) بنفس معايير cutVerticalClip (1080×1920 + watermark). التوقيتات كتبقى صحيحة حتى إلا الـVOD طولو مختلف.

## 8. الجدولة اليومية المتسلسلة (auto scheduler)

- Endpoint: `POST /api/scheduler {"action":"auto"}` — جدولة + نشر فالقنوات الأربعة دفعة وحدة.
- المنطق (`src/lib/autoschedule.ts`): كل قناة مربوطة كتاخد حتى 3 نشرات/نهار فالأوقات الذهبية (12:00 / 18:00 / 21:00 بتوقيت المغرب = 11/17/20 UTC)، كتعمر بالترتيب حسب score تنازلي، وبلا تكرار الأماكن (±90s). الأفق: 4 أيام قدام.
- Tick داخلي: أي كليب `scheduledAt <= now` و approved وغير منشور كيتنشر دابا؛ فشل quota → إعادة برمجة 09:15.
- القنوات غير المربوطة كيتجاهلو بأمان (main/Romance مربوطين، TIPS/WILD كتسنى credentials).
- Cron 573657: ×3/نهار على 12:15 / 18:15 / 21:15 (المغرب) — بعد كل وقت ذهبي مباشرة.
- Idempotent: تكرار النداء ما كيضاعفش الجدولة.
