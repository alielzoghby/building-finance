# النشر المجاني — خطوة بخطوة

كل اللي تحت مجاني. هتحتاج 3 حسابات مجانية:

- **Neon** للداتابيز: https://neon.tech
- **Cloudflare** للسيرفر والموقع والنسخ الاحتياطي: https://dash.cloudflare.com
- **Expo** لبناء ملف الأندرويد: https://expo.dev

الأوامر مكتوبة لـ **PowerShell** على ويندوز، وبتتشغّل من فولدر المشروع الرئيسي.

---

## 1) الداتابيز (Neon)

1. اعمل Project جديد، واختار المنطقة **AWS Europe (Frankfurt)** لأنها الأقرب لمصر.
2. من Connection Details اقفل **Connection pooling**، وانسخ الرابط. ده الرابط المباشر، وشكله كده:
   `postgresql://USER:PASSWORD@ep-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`
3. احفظه في متغير علشان الأوامر الجاية:
   ```powershell
   $env:DATABASE_URL = "postgresql://...الرابط المباشر..."
   ```

> متشغّلش migrations دلوقتي. الخطوة 4 هي اللي بتعملها.

---

## 2) السيرفر (Cloudflare Workers)

```powershell
npx wrangler login
```

الأمر ده بيفتح المتصفح علشان توافق.

**أ) الربط بالداتابيز (Hyperdrive):**

```powershell
npx wrangler hyperdrive create building-finance-db --connection-string="$env:DATABASE_URL"
```

انسخ الـ `id` اللي هيطلع، وحطه مكان `REPLACE_WITH_HYPERDRIVE_ID` في `apps/api/wrangler.jsonc`.

**ب) مكان النسخ الاحتياطي اليومي (R2):**

1. من لوحة Cloudflare افتح **R2** ← **Enable**. هيطلب منك تضيف كارت، بس أول 10GB مجاناً، والنسخ بتاعتنا حجمها كيلوبايتات.
2. وبعدين:
   ```powershell
   npx wrangler r2 bucket create building-finance-backups
   ```

**ج) الأسرار:** دي متتكتبش في أي ملف.

```powershell
# مفتاح التوقيع (عشوائي، 48 حرف)
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 48 | ForEach-Object {[char]$_}) | npx wrangler secret put JWT_SECRET -c apps/api/wrangler.jsonc
# مفتاح أول تشغيل (هنمسحه بعد الخطوة 4)
-join ((48..57)+(97..122) | Get-Random -Count 24 | ForEach-Object {[char]$_}) | Tee-Object -Variable BOOT | npx wrangler secret put BOOTSTRAP_TOKEN -c apps/api/wrangler.jsonc
$BOOT
```

انسخ الكلمة اللي هتظهر من `$BOOT`، هتحتاجها في الخطوة 4 لو هتبدأ من الأول.

**د) النشر:**

```powershell
npm run deploy:api
```

هيطلعلك رابط السيرفر، زي `https://building-finance-api.<اسمك>.workers.dev`. جرّبه:

```powershell
Invoke-RestMethod https://building-finance-api.<اسمك>.workers.dev/health

```

المفروض يرد بـ `ok: True`.

---

## 3) الموقع (Cloudflare Pages)

1. انسخ `apps/mobile/.env.production.example` لملف جديد اسمه `apps/mobile/.env.production`، واكتب فيه رابط السيرفر.
2. انشر:
   ```powershell
   npm run deploy:web
   ```
   أول مرة هيسألك يعمل Project اسمه `building-finance`، وافق. هيطلعلك رابط زي `https://building-finance.pages.dev`.
3. **مهم:** لو الرابط طلع مختلف، اكتبه في `ALLOWED_ORIGINS` في `apps/api/wrangler.jsonc` واعمل `npm run deploy:api` تاني. من غير كده الموقع مش هيقدر يكلّم السيرفر.

---

## 4) أول تشغيل — اختار طريقة واحدة

### الطريقة أ: انقل الداتا اللي عندك على الجهاز (الموصى بيها لو دخلت بيانات حقيقية)

1. اقفل السيرفر المحلي (Ctrl+C على `npm run api:local`).
2. خد نسخة من الداتا المحلية:
   ```powershell
   npm run db:backup -- --pglite apps/api/.data/pglite --out local-backup.json
   ```
3. رجّعها على Neon. الأمر ده بيعمل الـ migrations بنفسه، وبيتأكد إن الأرصدة مطابقة قبل ما يحفظ:
   ```powershell
   npm run db:restore -- --file local-backup.json
   ```
4. ادخل بنفس الإيميل وكلمة السر اللي على جهازك.

### الطريقة ب: ابدأ من الأول

```powershell
npm run api:migrate
$body = @{ building = @{ name = "اسم العمارة"; address = "العنوان"; floorsCount = 12 }; admin = @{ fullName = "اسمك"; email = "you@example.com"; password = "كلمة-سر-قوية" } } | ConvertTo-Json -Depth 3
Invoke-RestMethod -Method Post -Uri https://building-finance-api.<اسمك>.workers.dev/setup/bootstrap -Headers @{ "X-Bootstrap-Token" = $BOOT } -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

### في الحالتين، بعد ما تخلص:

```powershell
npx wrangler secret delete BOOTSTRAP_TOKEN -c apps/api/wrangler.jsonc
```

كده رابط أول تشغيل بيتقفل نهائي، وبيرد "غير موجود".

---

## 5) تطبيق الأندرويد (APK)

```powershell
cd apps/mobile
npx eas-cli login
npx eas-cli init
```

`eas-cli init` بيضيف رقم المشروع في `app.json`.

1. في `apps/mobile/eas.json` حط رابط السيرفر مكان `REPLACE_WITH_SUBDOMAIN`.
2. ابدأ البناء (بياخد حوالي 10–20 دقيقة على سيرفرات Expo):
   ```powershell
   npx eas-cli build -p android --profile preview
   ```
3. في الآخر هيطلعلك رابط ومعاه QR code. افتحه من الموبايل ونزّل الـ APK، ووافق على "تثبيت من مصادر غير معروفة".

لما تحب تعمل نسخة جديدة من التطبيق، كرّر الخطوة 2 بس.

---

## 6) بعد النشر — راجع الحاجات دي

- [ ] غيّر كلمة سرك من **المزيد ← تغيير كلمة السر** لو كانت كلمة تجربة.
- [ ] من **المزيد ← النسخ الاحتياطي** المفروض يظهر "فيه نسخة تلقائية كل يوم". نزّل نسخة يدوي واحفظها في Drive.
- [ ] تاني يوم الصبح اتأكد إن النسخة التلقائية اتعملت: هتلاقيها في نفس الشاشة بعلامة "تلقائي"، أو في R2.
- [ ] اعمل حسابات للمحاسب والمشاهدين من شاشة المستخدمين، وبلاش تدّي حد صلاحية مدير غير لما يكون لازم.

---

## 7) الربط بـ GitHub — أي تعديل يتنشر لوحده

بعد ما تعمل الخطوات من 1 لـ 5 مرة واحدة يدوي، اربط المشروع بـ GitHub. من بعدها، أي push على فرع `main` هيعمل ده لوحده بالترتيب:

1. يشغّل كل الاختبارات. **لو أي اختبار فشل، مفيش نشر خالص**، والنسخة اللي شغالة بتفضل زي ما هي.
2. يعمل الـ migrations الجديدة على Neon.
3. ينشر السيرفر.
4. ينشر الموقع.

ملف الأندرويد مش بيتبني لوحده (ده اختيارك): بتدوس زرار لما تحب نسخة جديدة. أغلب التعديلات بتبان على الموبايل من غير APK جديد، لأن الحسابات كلها على السيرفر. محتاج APK جديد بس لما الشاشات نفسها تتغير.

### أ) اعمل الـ repo (لازم يكون **Private**)

1. على https://github.com/new اعمل repo اسمه `building-finance`، واختار **Private**. مفيش أسرار في الكود، بس ده مشروع حسابات.
2. من فولدر المشروع:
   ```powershell
   git add .
   git commit -m "Initial version"
   git remote add origin https://github.com/<اسمك>/building-finance.git
   git push -u origin main
   ```
   الـ `.gitignore` بيمنع رفع الداتا المحلية (`.data`) وملفات النسخ الاحتياطي وملفات `.env`. اتأكد بـ `git status` قبل أول commit إن مفيش ملف `backup` أو `.env.production` في القايمة.

### ب) مشروع الموقع على Cloudflare

لو كنت عملت الخطوة 3 قبل كده، المشروع موجود ومش محتاج تعمل حاجة. لو لأ:

```powershell
npx wrangler pages project create building-finance --production-branch main
```

### ج) مفتاح Cloudflare لـ GitHub

1. https://dash.cloudflare.com/profile/api-tokens ← **Create Token** ← اختار القالب **Edit Cloudflare Workers**.
2. زوّد الصلاحيتين دول: **Account → Cloudflare Pages → Edit** و **Account → Hyperdrive → Edit**.
3. انسخ الـ Token. الـ **Account ID** هتلاقيه في الصفحة الرئيسية للوحة Cloudflare، على اليمين.

### د) مفتاح Expo (علشان زرار الـ APK)

https://expo.dev/settings/access-tokens ← **Create token** وانسخه.

> متنساش: نتيجة `npx eas-cli init` (رقم المشروع في `app.json`) والرابط اللي في `eas.json` لازم يكونوا اترفعوا مع الكود.

### هـ) حط الأسرار في GitHub

في الـ repo: **Settings → Secrets and variables → Actions**

| النوع                    | الاسم                   | القيمة                                                             |
| ------------------------ | ----------------------- | ------------------------------------------------------------------ |
| Secret                   | `CLOUDFLARE_API_TOKEN`  | المفتاح من (ج)                                                     |
| Secret                   | `CLOUDFLARE_ACCOUNT_ID` | الـ Account ID                                                     |
| Secret                   | `DATABASE_URL`          | رابط Neon **المباشر**                                              |
| Secret                   | `EXPO_TOKEN`            | المفتاح من (د)                                                     |
| Variable (تاب Variables) | `API_URL`               | رابط السيرفر، زي `https://building-finance-api.<اسمك>.workers.dev` |

وبعدين من **Settings → Environments** اعمل environment اسمه `production`. ده مكانه اللي بيتنشر عليه، وتقدر بعد كده تخلّيه يستنى موافقتك قبل أي نشر لو حبيت.

### و) جرّب

- عدّل أي حاجة صغيرة واعمل push، وافتح تاب **Actions** في GitHub. هتلاقي "Deploy" شغال، والعلامة الخضرا معناها إنه اتنشر.
- **APK جديد:** Actions ← **Android APK** ← **Run workflow**. البناء بيكمل على expo.dev، ورابط التنزيل بيظهر هناك.
- لو حاجة فشلت، دوس عليها في Actions هتلاقي السبب، والنسخة اللي شغالة مبتتأثرش.

---

## التحديثات بعد كده

**لو ربطت GitHub (الخطوة 7):** اعمل push على `main` وخلاص.

**من غير GitHub**، النشر يدوي:

```powershell
$env:DATABASE_URL = "...الرابط المباشر..."
npm run api:migrate        # لو فيه migrations جديدة (آمن تشغّله في أي وقت)
npm run deploy:api
npm run deploy:web
```

والـ APK: `npx eas-cli build -p android --profile preview` من `apps/mobile`.

> **قاعدة مهمة للـ migrations:** الـ migration بيتنفذ قبل الكود الجديد. علشان كده أي migration لازم يكون "إضافة" (عمود جديد ليه default، أو جدول جديد)، علشان الكود القديم يفضل شغال الثواني اللي بينهم. أي تعديل في الكود أنا بعمله بيمشي على القاعدة دي.

---

## الاسترجاع من نسخة احتياطية

1. اعمل **Branch جديد فاضي** أو Project جديد في Neon، وخد الرابط المباشر بتاعه.
2. رجّع النسخة:
   ```powershell
   $env:DATABASE_URL = "...رابط الداتابيز الجديدة..."
   npm run db:restore -- --file building-finance-backup-2026-11-04.json
   ```
   الأمر بيرفض لو الداتابيز مش فاضية، أو لو الأرصدة بعد الاسترجاع مش مطابقة للنسخة. ولو رفض، مبيكتبش أي حاجة.
3. حدّث Hyperdrive علشان يشاور على الداتابيز الجديدة:
   ```powershell
   npx wrangler hyperdrive update <HYPERDRIVE_ID> --connection-string="$env:DATABASE_URL"
   ```

النسخ التلقائية موجودة في R2 (`backups/YYYY-MM-DD.json`، آخر 30 يوم). تنزّل أي واحدة منها كده:

```powershell
npx wrangler r2 object get building-finance-backups/backups/2026-11-04.json --file backup.json --remote
```

---

## لو الدخول وقع بعد النشر

لو تسجيل الدخول على السيرفر الحقيقي رجّع خطأ Cloudflare **1102** (تعدّي وقت المعالجة)، فده معناه إن تشفير كلمة السر تقيل على الخطة المجانية:

1. في `apps/api/wrangler.jsonc` غيّر `PBKDF2_ITERATIONS` لـ `"50000"` واعمل `npm run deploy:api`.
2. غيّر كلمات سر المستخدمين من شاشة المستخدمين، علشان تتحفظ بالإعداد الجديد.

---

## حدود الخطط المجانية (أكتر من كفاية لعمارة)

| الخدمة             | الحد المجاني                        |
| ------------------ | ----------------------------------- |
| Cloudflare Workers | 100,000 طلب في اليوم                |
| Neon               | 0.5 GB داتا (تكفي سنين)             |
| R2                 | 10 GB تخزين                         |
| Cloudflare Pages   | غير محدود للمواقع الثابتة           |
| EAS Build          | عدد builds محدود كل شهر، وكافي جداً |

**مش مجاني:** النشر على Google Play (‎$25 مرة واحدة) وApp Store (‎$99 في السنة)، ودول مش مطلوبين لأننا بنوزّع APK وموقع.
