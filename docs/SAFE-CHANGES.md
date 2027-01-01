# إزاي تعدّل من غير ما تكسر حاجة · Changing the system safely

للي هيعدّل في الكود من جهازه، بنفسه أو بمساعد ذكي زي Claude Code.
For whoever changes the code on their own computer, by hand or with an assistant such as Claude Code.

## أول مرة على الجهاز · Once on a new computer

```bash
git clone https://github.com/andrownader/medix-hrm.git
cd medix-hrm
npm install
```

`npm install` بيشغّل حارس قبل كل إرسال: أي تعديل بيكسر فحص، الـ `git push` بتاعه بيقف.
`npm install` also sets a guard: a `git push` whose change breaks a check is stopped.

محتاج Node.js 24 وجوجل كروم. · Needs Node.js 24 and Google Chrome.

## كل تعديل · Every change

1. **فرع جديد، ومش على `master` أبداً.** · A new branch, never on `master`: `git switch -c my-change`
2. جرّب على جهازك بناس متألفة. · Try it with made-up people: `npm run demo`, then http://localhost:4000
3. **اسأل التعديل بيلمس إيه.** · Ask what the change touches: `npm run changed`
   بيقول بالعربي والإنجليزي: أنهي أجزاء اتغيرت، أنهي أجزاء بتعتمد عليها، تفتح أنهي صفحة وبأنهي دور، وتاخد بالك من إيه (فلوس، قاعدة بيانات، دخول، نشر، أو فحص اتشال).
4. **شغّل كل الفحوصات بأمر واحد.** · Run every check with one command: `BROWSER=chrome npm run guard`
   آخر سطر بيقول: تمام، أو فيه حاجة اتكسرت ما تبعتش. · The last line says whether to send it.
5. ابعت الفرع وافتح Pull request. · Push the branch and open a pull request.
   GitHub بيعيد كل الفحوصات، وبيكتب في صفحة «Checks» التعديل بيلمس إيه. Cloudflare بيعمل نسخة تجربة للفرع لوحده.
   GitHub runs every check again and writes what the change touches; Cloudflare makes a trial copy of that branch.
6. جرّب الصفحات المكتوبة على نسخة التجربة، وخد نسخة احتياطية من الموقع الحقيقي، وبعدها ادمج.
   Try the listed pages on the trial copy, save a backup of the live site, then merge.

**الدمج في `master` بينشر على الموقع الحقيقي على طول.** و`master` مقفول: مفيش دمج غير من Pull request وكل الفحوصات ناجحة. · **A merge to `master` goes to the live site at once.** `master` is locked: only a pull request whose checks pass can be merged.

## إيه اللي بيتفحص · What is checked

| الفحص · Check | بيمسك إيه · What it catches | فين · Where |
| --- | --- | --- |
| `scripts/check-source.mjs` | بيانات حقيقية أو مفاتيح في الكود، وملف مش بيشتغل · private data or keys, a file that does not parse | جهازك، GitHub، وقبل النشر · your computer, GitHub, before publishing |
| `scripts/check-bundle.mjs` | نسخة Cloudflare مش بتتبني · the Cloudflare version does not build | نفس الأماكن · the same |
| `scripts/test-all.mjs` | قواعد النظام: حساب المرتب، الموافقات، مين يشوف إيه، السلف، الإجازات · the rules: pay, approvals, who sees what, loans, leave | نفس الأماكن · the same |
| `tests/browser/check.mjs` (Playwright) | كل صفحة بكل دور على موبايل وكمبيوتر: خطأ، أو صفحة مكسورة، أو حاجة خارجة عن الشاشة · every page as every role on a phone and a computer | جهازك وGitHub · your computer and GitHub |
| `scripts/what-changed.mjs` | بيقول التعديل بيلمس إيه، ومش بيوقف حاجة · explains, stops nothing | جهازك وGitHub · your computer and GitHub |

### المرتبات بالذات · Pay in particular

`tests/pay-stays.test.js` فيه مرتب شهر كامل لـ ٥٠ موظف متألفين، بالقرش. أي تعديل بيغيّر مرتب أي حد، الفحص بيقف ويقول مين واتغير من كام لكام.
It holds a whole month's pay of fifty made-up people. A change that moves anybody's pay stops there and says whose, from what to what.
لو التغيير مقصود · If the change is meant: `node tests/pay-stays.test.js --accept`، والأرقام الجديدة بتظهر في المراجعة.

## حاجات ما تتعملش · Never

- ما تمسحش فحص ولا تخفّفه عشان ينجح. فحص بيفشل معناه إن قاعدة اتكسرت. · Never delete or loosen a check to make it pass.
- ما تحطش أسامي أو مرتبات أو باسوردات حقيقية في الكود: المستودع مفتوح للكل. · Never put real names, pay or passwords in the code: the repository is public.
- ما تغيّرش `wrangler.jsonc` ولا `cloudflare/` من غير حد فاهم: دول عنوان الموقع الحقيقي وبياناته. · Do not change them without somebody who knows them: they are the live address and its data.
- ما تكتبش على `master` على طول. · Never push straight to `master`.

## لو حاجة اتكسرت بعد النشر · If something breaks after publishing

1. `npx wrangler rollback --name medix-hrm` بيرجّع النسخة اللي قبلها في ثواني. · puts the version before it back.
2. غيّر `"live"` لـ `false` في `cloudflare/auto-deploy.json`، عشان الدمج الجاي ما ينشرش. · so the next merge does not publish.
3. الرجوع بيرجّع البرنامج مش البيانات. البيانات بترجع من النسخة الاحتياطية. · A rollback returns the program, not the data.
