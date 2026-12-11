# 🧠 كيفاش AI خدام فهاد المشروع — GTA 6 Vibes AI Studio

> توثيق كامل لكيفاش الذكاء الاصطناعي خدام داخل الاستديو — تحدث آخر مرة: 2026-12-11.

هاد الاستديو هو **مصنع كليبات أوتوماتيكي بالذكاء الاصطناعي**: كيصايط على بثوث مباشرة
(VODs) ديال GTA RP / GTA 6 من Kick وTwitch، كيلقى أحسن اللحظات بـGLM، كيقطعهم عمودي
1080×1920، كيكتب لهم عناوين بالدارجة، وكينشرهم على YouTube Shorts — بلا تدخل بشري.

---

## 1. الخريطة العامة — من VOD حتى YouTube

```
Kick / Twitch VOD
        │
        ▼
┌──────────────────┐   yt-dlp (curl_cffi + browser UA)
│  Hunter صياد     │   يبحث ويحمّل VODs
└──────────────────┘
        │
        ▼
┌──────────────────┐   FFmpeg كيستخرج عينات frames
│  GLM Vision      │   ← z-ai-web-dev-sdk (glm-4.x vision)
│  تحليل اللحظات   │   كيعطي score 0-100 لكل لحظة
└──────────────────┘
        │
        ▼
┌──────────────────┐   FFmpeg crop/scale → 1080×1920
│  تقطيع عمودي     │   كليب + thumbnail PNG
└──────────────────┘
        │
        ▼
┌──────────────────┐   GLM Text + قواعد محرك التعلم
│  Metadata عربية  │   عنوان + وصف + هاشتاغات
│  + TitleLint     │   فحص 60 حرف، كلمات غامضة، فجوة فضول
└──────────────────┘
        │
        ▼
┌──────────────────┐   نشر مباشر ولا مجدول (scheduler)
│  YouTube Shorts  │   قناة رئيسية + قناة رومانسية
└──────────────────┘
```

---

## 2. المحركات (src/lib) — شنو كيدير كل واحد

### `hunter.ts` — الصياد
- كيبحث على VODs جديدة عبر `searchCandidates()`: كلمات مفتاحية محفوظة فالإعدادات
  (romanceQueries للقناة الرومانسية + كلمات القناة الرئيسية).
- Kick حذف `recent_vods` من API — كاين fallback كيجيب `/api/v2/channels/{channel}/videos`
  عبر curl بـUser-Agent ديال متصفح.
- `runHuntCycle()` كيدير دورة كاملة: بحث ← تحميل (حد 15 دقايق) ← تسجيل Video فDB ←
  إطلاق pipeline.
- `hunterTick()` + `ensureHunterLoop()` = حلقة خلفية كتشتغل دغيا كل شوية.

### `glm.ts` — مخ الاستديو (z-ai-web-dev-sdk)
كل النداءات كيمشيو لـGLM عبر ZAI. كاين 4 برومبتات نظام:

| البرومبت | الخدمة | المدخل | المخرج |
|---|---|---|---|
| `EVAL_SYSTEM_PROMPT` | تقييم لحظات | عينات frames (ماشي الفيديو كامل) | score 0-100 + سبب |
| `METADATA_SYSTEM_PROMPT` | عنوان القناة الرئيسية | context ديال اللحظة | JSON: title/description/hashtags |
| `ROMANCE_EVAL_SYSTEM_PROMPT` | كشف لحظات رومانسية | frames | score + سبب |
| `ROMANCE_METADATA_SYSTEM_PROMPT` | عنوان القناة الرومانسية | context | JSON رومانسي |

**قاعدة الأمانة**: البرومبتات ديال التقييم كيوصفو بالضبط شنو يشوف (عينة frames) —
وقت ما كيديعيش AI، كل شي كيرجع heuristics بدل ما يفشل الpipeline.

### 🔗 الربط الجديد: `lessons.ts` — دروس محرك التعلم داخل العناوين
- `buildLessonsPromptBlock()` كيقرأ بنك الدروس (`data/learning/notes.json`) اللي
  جمعه محرك التعلم، وكيختار أحسن الدروس من مواضيع العناوين (الهوك، الصياغة،
  الباكجينج، الاحتفاظ، سرد القصة) + القواعد الذهبية ⭐5.
- الكتلة كتزاد على `METADATA_SYSTEM_PROMPT` و`ROMANCE_METADATA_SYSTEM_PROMPT`
  قبل كل نداء GLM — يعني **كل عنوان جديد كيكتب بالقواعد اللي تعلمها الاستديو**.
- بلا دروس → كترجع نص فارغ والخدمة كتستمر عادية.
- Cache 10 دقايق باش ما نقراوش JSON فكل نداء.

### `titleLint.ts` — فحص العناوين قبل النشر
مأخوذ من yt-package skill مع قواعد عربية، وكاين دابا قواعد جاية من الدروس:
- ✂️ **60 حرف** = حد الديسكتوب (فوق ← -12)، **100 حرف** حد يوتيوب (فوق ← -30).
- 🚫 **كلمات غامضة** (مذهل/رهيب/insane/amazing...) ← -10 لكل وحدة — بدلها برقم/اسم/تاريخ.
- 🅰️ ALL-CAPS فوق جوج كلمات ← -10 (spam).
- 🔢 **رقم** فالعنوان ← +5 ثقة.
- ❓ **فجوة فضول** (جديدة، من دروس التعلم): سؤال "؟" ولا بادئة "علاش/واش/شنو..."
  ولا كلمات تويست ("النهاية/ما توقعش/مفاجئة") ← +5.
- 🪝 **بداية ضعيفة** (جديدة): أول كلمة غامضة ← -5.
- `clampTitle()` كيقطع فحد الكلمة.
- مربوط فكل مسارات النشر: publish route + romance route.

### `pipeline.ts` — الخط الإنتاجي
`runPipeline(videoId, jobId)`: تحميل ← استخراج عينات ← GLM تقييم ← ترشيح لحظات
(scores عالية) ← تقطيع FFmpeg 1080×1920 ← generateMetadata (بقواعد الدروس) ←
حفظ Clip فDB بحالة approved/candidate. كل شي كيتسجل فجدول Job مع log.

### `romance.ts` — وحدة القناة الرومانسية
دورة مستقلة: بحث بكلمات رومانسية ← تحميل ← تقييم رومانسي (score ≥ romanceMinScore=80
باش يتنشر — فلتر صارم بطلب المشغل) ← تقطيع ← metadata رومانسية ← نشر على قناة Romanci.
كما فيها fallback: فشل تحميل يوتيوب ← دورة Kick عادية (plan B).

### `youtubePublish.ts` + `youtube.ts` — النشر
- OAuth للقناة الرئيسية + قناة الرومانسية (creds فالإعدادات).
- `enrichForPublish()`: وصف محسن + tags قبل الرفع.
- النشر عبر YouTube Data API v3 (shorts = فيديو عمودي عادي).

### `scheduler.ts` (api/scheduler) — الجدولة
- `{"action":"schedule","clipId","at"}` → جدولة كليب فوقت محدد.
- `{"action":"tick"}` → كينشر كلشي اللي وصل وقتو (كيعاود يتحرك عبر cron خارجي).

### `rea.ts` — عين الاستديو (Reverse Engineer Anything)
- كيستعمل أداة **REA** (npx rea-agents) اللي كتخدم بمتصفح Chromium حقيقي (Playwright).
- `reaCapturePage(url)` = زيارة حقيقية ← Evidence: DOM كامل + accessibility tree +
  screenshot + URL النهائي.
- كيستخرج نص المقال من الدوم (تنظيف tags/entities) — fallback: `page_reader` ديال z-ai.
- الاستعمالات: محرك التعلم، والفحص البصري للواجهات (شوفنا بيه حتى أخطاء hydration
  فصفحة التعلم وصححناهم).

### `learning.ts` — محرك التعلم ("مهارة وتعلم")
المنهج: 9 مواضيع ديال الاحتراف (الهوك، الاحتفاظ، سرد القصة، الباكجينج، الانتظام،
الخوارزمية، الصياغة، قراءة الأرقام، عقلية المحترف).

الدورة لكل موضوع:
1. `web_search` (z-ai function) ← مقالات احترافية.
2. **REA** كيقرا كل مقال بدليل حقيقي.
3. GLM كيخلاص لدروس بالدارجة + كيفاش نطبقوهم فالاستديو + تقييم 1-5.
4. الدروس كيتسجلو فـ `data/learning/notes.json` (مع dedup حسب المصدر).
5. `digestSkillFile()` كيجمع كلشي فـ `skills/creator-learning/SKILL.md`.
6. الدروس كيتعرضو فصفحة `/learning` داخل الاستديو، **وكيتحقنو فبرومبتات العناوين** (lessons.ts).

Cron يومي 10:00 (Casablanca) كيدير دورة بحث جديدة أوتوماتيك — الاستديو كيتطور وحدو.

---

## 3. البيانات (Prisma + SQLite)

DB: `db/custom.db` (SQLite). الجداول المهمة:

| الجدول | شنو فيه |
|---|---|
| `Video` | VODs المحملة |
| `Job` | مهام المعالجة + logs |
| `Clip` | الكليبات (score, paths, metadata, status, youtubeId, scheduledAt) |
| `RomanceClip` / `RomanceRun` | الكليبات والدورات الرومانسية |
| `TipsRun` / `TipsClip` | وحدة TIPS |
| `HuntRun` | دورات الصياد |
| `Setting` | كل إعدادات الاستديو (key/value) |

الإعدادات الحرجة: `romanceMinScore=80`, `romanceAutoPublish=true`,
`hunterDownloadMinutes=15`, `glmTextModel`, `glmVisionModel`, `aiEnabled`.

ملفات التعلم (خارج DB): `data/learning/notes.json` (بنك الدروس) +
`data/learning/screenshots/` (لقطات REA) + `skills/creator-learning/SKILL.md`.

---

## 4. الواجهات

| الصفحة | الدور |
|---|---|
| `/` | الاستوديو الرئيسي: صيد، معالجة، كليبات، نشر، ترمينال، قتل العمليات |
| `/romance` | وحدة القناة الرومانسية المعزولة |
| `/learning` | مهارة وتعلم: المنهج، بحث وتعلم، SKILL.md، بنك الدروس، سجل الجلسات |

API رئيسية: `/api/hunter`, `/api/romance`, `/api/clips/{id}/publish`,
`/api/scheduler`, `/api/learning`, `/api/settings`, `/api/stats`, `/api/kill`,
`/api/terminal`.

---

## 5. المهام المجدولة (cron خارج الاستديو)

| المهمة | التوقيت |
|---|---|
| قنص رومانسي ×3 | 10:30 / 17:30 / 23:30 (Casablanca) |
| **تعلم يومي (جديد)** | 10:00 — دورة بحث REA + تحديث SKILL.md + حقن الدروس فالعناوين |

---

## 6. التشغيل والصيانة

- **تشغيل السيرفر**: `bash /home/z/my-project/scripts/start-server.sh`
  (كيرن من `/home/z/build-run` — نسخة محمية من الproject، بعد أي تعديل كود:
  `rsync -a /home/z/my-project/src/ /home/z/build-run/src/`).
- **الاعتماديات**: bun + Next 16 + Prisma + yt-dlp (فـ `/home/z/.venv`) + curl_cffi.
- **نسخ احتياطية**: `backups/backup-*.tar.gz` (كاملة: src + db + data + skills + .env)
  + GitHub: `brontou/gta6-vibes-ai-studio`.
- **بعد sandbox reset**: إعادة تثبيت yt-dlp/curl_cffi، إعادة تشغيل السيرفر،
  تنظيف Jobs اليتيمة، والاستعانة بالنسخة الاحتياطية.

---

## 7. القنوات

| القناة | النوع | المصدرون منه |
|---|---|---|
| `@GTA6VibesShort` | الرئيسية — قيصات عادية | pipeline الرئيسي |
| Romanci | رومانسية | وحدة romance (score ≥ 80) |

---

## 8. قواعد مهمة (من محرك التعلم — مختصر)

1. الهوك فأول 3 ثواني/كلمات — سؤال، رقم، ولا مشهد صادم.
2. رقم أو اسم حقيقي بدل صفات غامضة.
3. فجوة فضول (تويست/ما توقعش) كتوقف السكرول.
4. نص على الشاشة فأول ثواني باش الكليب يخدم حتى بلا صوت.
5. كل كليب قصة صغيرة: وضع ← توتر ← نتيجة.
6. النشر المنتظم فأوقات ثابتة كيعلم الجمهور والخوارزمية.
7. نص عربي قوي فالميتاداتا — الجمهور عربي.

النسخة الكاملة ديال الدروس: `skills/creator-learning/SKILL.md`.
