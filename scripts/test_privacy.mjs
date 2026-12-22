import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readPage } from "./lib/read_page.mjs";

// Критерий 1: согласие на обработку ПДн, политика, получатели.
// Использование: node scripts/test_privacy.mjs [--live] [--break=имя] [--root=папка]
// Тест проверяет СТРУКТУРУ (ссылки, разделы, получатели, соответствие полей заказа тексту документов),
// а не юридическую правильность текстов. Это не юридическая консультация.
// Режим по умолчанию (демо, «кейс-фантом»): документы обязаны быть помечены как шаблон (плашка «ШАБЛОН»,
// noindex, заглушки вида [ЗАГЛУШКА: …]). Режим --live (боевой запуск): заглушек и плашки быть не должно.
// --break=имя портит данные в памяти (файлы не меняет), чтобы проверить, что нужная проверка краснеет.
// Ничего не отправляет наружу.
const args = process.argv.slice(2);
const live = args.includes("--live");
const breakName = args.find((arg) => arg.startsWith("--break="))?.slice(8) ?? "";
const root = args.find((arg) => arg.startsWith("--root="))?.slice(7) ?? ".";

const readOptional = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : null);
let { html: index, js } = readPage(join(root, "index.html"));
let soglasie = readOptional("soglasie.html");
let politika = readOptional("politika.html");
const sendPhp = readOptional("send.php") ?? "";

// Порча данных для проверки самих проверок.
const breaks = {
  "consent-checked": () => { index = index.replace(/(name="personal-data-consent")/, "$1 checked"); },
  "consent-optional": () => { index = index.replace(/(name="personal-data-consent") required/, "$1"); },
  "no-label-link": () => { index = index.replace(/<label\b[^>]*>[\s\S]*?<\/label>/gi, (label) => (/personal-data-consent/.test(label) ? label.replace(/href="soglasie\.html"/g, 'href="#"') : label)); },
  "no-new-tab": () => { index = index.replace(/<label\b[^>]*>[\s\S]*?<\/label>/gi, (label) => (/personal-data-consent/.test(label) ? label.replace(/\starget="_blank"/g, "") : label)); },
  "no-form-policy-link": () => { index = index.replace(/<form\b[\s\S]*?<\/form>/gi, (form) => form.replace(/href="politika\.html"/g, 'href="#"')); },
  "no-footer-link": () => { index = index.replace(/<footer\b[\s\S]*?<\/footer>/gi, (footer) => footer.replace(/href="politika\.html"/g, 'href="#"')); },
  "footer-whatsapp": () => { index = index.replace("</footer>", "<p>WhatsApp</p></footer>"); },
  "form-whatsapp": () => { index = index.replace("</form>", "<p>Подтвердить в WhatsApp</p></form>"); },
  "no-soglasie-file": () => { soglasie = null; },
  "no-politika-file": () => { politika = null; },
  "no-cross-link": () => { soglasie = soglasie.replace(/href="politika\.html"/g, 'href="#"'); },
  "no-plashka": () => { soglasie = soglasie.replace(/ШАБЛОН/g, "ДОКУМЕНТ"); },
  "no-noindex": () => { politika = politika.replace(/<meta\b[^>]*name="robots"[^>]*>/i, ""); },
  "bad-stub": () => { politika = politika.replace(/\[ЗАГЛУШКА: [^\]]+\]/, "ЗАГЛУШКА"); },
  "no-stubs": () => { soglasie = soglasie.replace(/\[ЗАГЛУШКА: [^\]]+\]/g, "x"); politika = politika.replace(/\[ЗАГЛУШКА: [^\]]+\]/g, "x"); },
  "no-section": () => { soglasie = soglasie.replace(/Срок действия/g, "Прочее"); },
  "no-telegram": () => { soglasie = soglasie.replace(/Telegram/g, "Мессенджер"); },
  "no-hosting": () => { politika = politika.replace(/хостинг/gi, "сервер"); },
  "lost-field": () => { soglasie = soglasie.replace(/промокод/gi, "код"); },
  "new-field": () => { js = js.replace(/(\n)(\s*)website:/, "$1$2tracking_id: 1,$1$2website:"); },
  "cookies-in-code": () => { js += "\nlocalStorage.setItem('a', 'b');\n"; },
  "no-cookie-claim": () => { politika = politika.replace(/не использует cookies/gi, "использует cookies"); },
  "no-sbp-block": () => { index = index.replace(/data-sbp-demo/g, "data-x"); },
  "mislabeled-tme": () => { index = index.replace('aria-label="Telegram"', 'aria-label="VK"'); },
  "real-domain-mail": () => { index = index.replace(/@example\.(com|net|org)/g, "@freshbatch.ru"); },
  "sbp-markers-only": () => { index = index.replace(/data-sbp-demo|data-simulate-sbp-payment|Симулировать оплату/g, "x"); js = js.replace(/data-sbp-demo|data-simulate-sbp-payment/g, "x"); },
};
if (breakName) {
  if (!breaks[breakName]) {
    console.log(`Неизвестное имя для --break: ${breakName}. Допустимо: ${Object.keys(breaks).join(", ")}`);
    process.exit(2);
  }
  breaks[breakName]();
}

const textOf = (html) => html.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const attrOf = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, "i"))?.[1];
const hasFlag = (tag, name) => new RegExp(`\\s${name}(?=[\\s>/=])`, "i").test(tag);
const linksTo = (html, file) => [...html.matchAll(/<a\b[^>]*>/gi)].map((match) => match[0]).filter((tag) => (attrOf(tag, "href") ?? "").split(/[?#]/)[0] === file);
const headingsOf = (html) => [...html.matchAll(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/gi)].map((match) => textOf(match[1]));
const strictStub = /\[ЗАГЛУШКА: [^\]]+\]/g;

const docs = [["soglasie.html", soglasie], ["politika.html", politika]];
// Для каждого документа: нет файла = проблема, иначе проблемы из функции.
const forDocs = (fn) => docs.flatMap(([name, content]) => (content === null ? [`${name}: нет файла`] : fn(name, content).map((problem) => `${name}: ${problem}`)));

const labels = [...index.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/gi)].map((match) => match[0]);
const consentLabel = labels.find((label) => /name\s*=\s*"personal-data-consent"/i.test(label)) ?? "";
const forms = [...index.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map((match) => match[0]);
const consentForm = forms.find((form) => /personal-data-consent/.test(form)) ?? "";
const footer = index.match(/<footer\b[\s\S]*?<\/footer>/i)?.[0] ?? "";

// 1. Галочка согласия.
const consentTags = [...index.matchAll(/<input\b[^>]*\sname\s*=\s*"personal-data-consent"[^>]*>/gi)].map((match) => match[0]);
const checkboxProblems = [];
if (consentTags.length !== 1) checkboxProblems.push(`полей согласия: ${consentTags.length} (нужно 1)`);
else {
  if (attrOf(consentTags[0], "type") !== "checkbox") checkboxProblems.push("поле согласия не checkbox");
  if (!hasFlag(consentTags[0], "required")) checkboxProblems.push("галочка не обязательна (нет required)");
  if (hasFlag(consentTags[0], "checked")) checkboxProblems.push("галочка отмечена заранее (checked)");
}

// 2. Ссылка на согласие в подписи галочки (и она открывается в новой вкладке, чтобы форма не терялась).
const labelProblems = [];
const labelLinks = linksTo(consentLabel, "soglasie.html");
if (labelLinks.length === 0) labelProblems.push("в подписи галочки нет ссылки на soglasie.html");
else {
  if (attrOf(labelLinks[0], "target") !== "_blank") labelProblems.push("ссылка на согласие не открывается в новой вкладке (нет target=\"_blank\"), форма может потеряться");
  if (!/\bnoopener\b/i.test(attrOf(labelLinks[0], "rel") ?? "")) labelProblems.push("у ссылки на согласие нет rel=\"noopener\"");
}

// 3. Политика доступна со страницы, где собираются данные (в форме), и из подвала.
const policyProblems = [];
if (linksTo(consentForm, "politika.html").length === 0) policyProblems.push("в форме заказа нет ссылки на politika.html");
if (linksTo(footer, "politika.html").length === 0) policyProblems.push("в подвале нет ссылки на politika.html");

// 4. Документы есть и ссылаются друг на друга.
const documentProblems = [];
for (const [name, content] of docs) if (content === null) documentProblems.push(`нет файла ${name}`);
if (soglasie !== null && linksTo(soglasie, "politika.html").length === 0) documentProblems.push("soglasie.html: нет ссылки на politika.html");
if (politika !== null && linksTo(politika, "soglasie.html").length === 0) documentProblems.push("politika.html: нет ссылки на soglasie.html");

// 5. Пометка шаблона (демо) или отсутствие заглушек (боевой режим).
const templateProblems = forDocs((name, content) => {
  const text = textOf(content);
  const strict = text.match(strictStub) ?? [];
  const loose = text.match(/ЗАГЛУШКА/g) ?? [];
  if (live) {
    return [...(loose.length ? [`осталось заглушек: ${loose.length}`] : []), ...(/ШАБЛОН/.test(text) ? ["осталась плашка «ШАБЛОН»"] : [])];
  }
  return [
    ...(/ШАБЛОН/.test(text) && /Вымышленный оператор/i.test(text) ? [] : ["нет плашки «ШАБЛОН. Вымышленный оператор»"]),
    ...(/<meta\b[^>]*name\s*=\s*"robots"[^>]*noindex/i.test(content) ? [] : ["нет <meta name=\"robots\" content=\"noindex\">"]),
    ...(strict.length === 0 ? ["нет ни одной заглушки [ЗАГЛУШКА: …]"] : []),
    ...(loose.length !== strict.length ? [`слово ЗАГЛУШКА вне формата [ЗАГЛУШКА: …]: ${loose.length - strict.length}`] : []),
  ];
});

// 6. Обязательные разделы (чек-лист по ст. 9 ч. 4 и ст. 18.1 152-ФЗ).
const required = {
  "soglasie.html": ["Оператор", "Цель обработки", "Какие данные", "Что мы делаем", "Кому передаются", "Срок действия", "Как отозвать"],
  "politika.html": ["Оператор", "Цель, данные", "Как обрабатываются", "Сколько хранятся", "Кому передаются", "Что сайт делает", "Как удаляются", "Ваши права"],
};
const sectionProblems = forDocs((name, content) => {
  const headings = headingsOf(content);
  return required[name].filter((part) => !headings.some((heading) => heading.includes(part))).map((part) => `нет раздела «${part}»`);
});

// 7. Получатели названы: Telegram и хостинг.
const recipientProblems = forDocs((name, content) => {
  const text = textOf(content);
  return [...(/Telegram/.test(text) ? [] : ["не назван получатель Telegram"]), ...(/хостинг/i.test(text) ? [] : ["не назван хостинг-провайдер"])];
});

// 8. Поля заказа из app.js описаны в документах.
const ignoredKeys = new Set(["website", "personal_data_consent"]); // website: скрытая ловушка для ботов, согласие: сама галочка
const fieldWords = { name: "имя", phone: "телефон", fulfillment: "способ получения", address: "адрес доставки", payment: "способ оплаты", messenger_confirmation: "мессенджер", promo_code: "промокод", items: "состав заказа" };
const fieldProblems = [];
const orderBody = js.match(/const order = \{\n([\s\S]*?)\n\s*\};/)?.[1];
if (!orderBody) fieldProblems.push("в app.js не найден объект order");
else {
  const lines = orderBody.split("\n");
  const indent = lines[0].match(/^\s*/)[0];
  const keys = lines.filter((line) => line.startsWith(indent) && /^\s*[A-Za-z_]\w*:/.test(line) && line.match(/^\s*/)[0] === indent).map((line) => line.trim().match(/^(\w+):/)[1]);
  for (const key of keys) {
    if (ignoredKeys.has(key)) continue;
    if (!fieldWords[key]) { fieldProblems.push(`поле заказа «${key}» не описано: добавьте его в документы и в таблицу теста`); continue; }
  }
  fieldProblems.push(...forDocs((name, content) => {
    const text = textOf(content).toLowerCase();
    return keys.filter((key) => fieldWords[key] && !text.includes(fieldWords[key])).map((key) => `нет упоминания «${fieldWords[key]}» (поле ${key})`);
  }));
}

// 9. Утверждение политики «нет cookies и хранилищ» не расходится с кодом.
const storageRegex = /document\.cookie|localStorage|sessionStorage|setcookie|session_start|indexedDB/i;
const claimProblems = [];
if (politika !== null && !/не использует cookies/i.test(textOf(politika))) claimProblems.push("politika.html: нет утверждения «не использует cookies»");
if (politika === null) claimProblems.push("politika.html: нет файла");
for (const [name, content] of [["index.html", index], ["assets/app.js", js], ["send.php", sendPhp]]) if (storageRegex.test(content)) claimProblems.push(`${name}: есть cookies или браузерное хранилище, а политика говорит, что их нет`);

// 10. Получатели, названные в форме, названы и в согласии.
const formText = textOf(consentForm);
const recipientsInForm = ["Telegram", "WhatsApp"].filter((name) => new RegExp(name, "i").test(formText));
const formRecipientProblems = soglasie === null ? ["soglasie.html: нет файла"] : recipientsInForm.filter((name) => !new RegExp(name, "i").test(textOf(soglasie))).map((name) => `в форме назван ${name}, а в согласии нет`);

// 11. Мессенджеры, названные в подвале (контакты), названы и в согласии.
const footerRecipients = ["Telegram", "WhatsApp"].filter((name) => new RegExp(name, "i").test(textOf(footer)));
const footerRecipientProblems = soglasie === null ? ["soglasie.html: нет файла"] : footerRecipients.filter((name) => !new RegExp(name, "i").test(textOf(soglasie))).map((name) => `в подвале назван ${name}, а в согласии нет`);

// 12. Демо-блок оплаты по СБП (F-8): в демо на месте, в боевом режиме убран и со страницы, и из скрипта (скрипт без блока падает).
const sbpMarkers = [
  ["index.html", index, "data-sbp-demo"],
  ["index.html", index, "data-simulate-sbp-payment"],
  ["index.html", index, "Симулировать оплату"],
  ["assets/app.js", js, "data-sbp-demo"],
  ["assets/app.js", js, "data-simulate-sbp-payment"],
];
const sbpProblems = sbpMarkers
  .filter(([, content, marker]) => content.includes(marker) === live)
  .map(([file, , marker]) => (live ? `осталось «${marker}» в ${file}` : `нет «${marker}» в ${file}`));
// Тексты демо-оплаты (F-36): в боевой сборке их нет. «Демо-заказ» и «Это демонстрация…» в демо-ветках законны, поэтому ищем точные фразы.
const sbpTextMarkers = [
  ["index.html", index, "демо-режим"],
  ["assets/app.js", js, "демо-оплату по СБП"],
  ["assets/app.js", js, "СБП (Демо)"],
  ["assets/app.js", js, "демо-режим"],
  ["assets/app.js", js, "оплата подтверждена (демо)"],
];
const sbpTextProblems = live
  ? sbpTextMarkers.filter(([, content, marker]) => content.toLowerCase().includes(marker.toLowerCase())).map(([file, , marker]) => `осталось текст «${marker}» в ${file}`)
  : [];

// 13–14. Контакты в подвале (F-12): иконки-ссылки на t.me подписаны «Telegram»; почта на зарезервированном домене примеров (RFC 2606), в --live заглушки заменены.
const contactLabelProblems = [];
for (const match of footer.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
  const [, attrs, inner] = match;
  if (!/href="https?:\/\/t\.me\//i.test(attrs) || inner.replace(/<[^>]*>/g, "").trim() !== "") continue;
  const label = attrs.match(/aria-label="([^"]*)"/i)?.[1] ?? "";
  if (!/Telegram/i.test(label)) contactLabelProblems.push(`иконка со ссылкой на t.me подписана «${label || "без подписи"}»`);
}
const reservedMailDomains = ["example.com", "example.net", "example.org"];
const mailDomains = [...footer.matchAll(/href="mailto:[^"@]*@([^"?]+)/gi)].map((match) => match[1].toLowerCase());
const contactStubProblems = live
  ? ["+7 (495) 000-00-00", "tel:+74950000000", "freshbatch_coffee", "@example."].filter((marker) => index.includes(marker)).map((marker) => `осталось «${marker}» в index.html`)
  : mailDomains.filter((domain) => !reservedMailDomains.includes(domain)).map((domain) => `почта в подвале на домене ${domain}, он не зарезервирован для примеров`);

const checks = [
  { title: "галочка согласия одна, обязательная и не отмечена заранее", problems: checkboxProblems },
  { title: "в подписи галочки есть ссылка на согласие (в новой вкладке, rel=noopener)", problems: labelProblems },
  { title: "политика доступна из формы заказа и из подвала", problems: policyProblems },
  { title: "soglasie.html и politika.html существуют и ссылаются друг на друга", problems: documentProblems },
  { title: live ? "боевой режим: в документах нет заглушек и плашки «ШАБЛОН»" : "демо: документы помечены как шаблон (плашка, noindex, заглушки [ЗАГЛУШКА: …] только в своём формате)", problems: templateProblems },
  { title: "в документах есть все обязательные разделы", problems: sectionProblems },
  { title: "получатели названы: Telegram и хостинг-провайдер", problems: recipientProblems },
  { title: "поля заказа из app.js описаны в обоих документах (и нет новых неописанных)", problems: fieldProblems },
  { title: "утверждение «не использует cookies» не расходится с кодом", problems: claimProblems },
  { title: "получатели, названные в форме заказа, названы и в согласии", problems: formRecipientProblems },
  { title: "мессенджеры, названные в контактах подвала, названы и в согласии", problems: footerRecipientProblems },
  { title: live ? "боевой режим: демо-блок оплаты по СБП убран со страницы и из скрипта" : "демо: демо-блок оплаты по СБП на месте (в боевом режиме его нужно заменить настоящей оплатой)", problems: [...sbpProblems, ...sbpTextProblems] },
  { title: "иконки-ссылки на t.me в подвале подписаны «Telegram»", problems: contactLabelProblems },
  { title: live ? "боевой режим: контакты-заглушки заменены (телефон, Telegram, почта)" : "демо: почта в подвале на зарезервированном домене (example.com, example.net, example.org)", problems: contactStubProblems },
];

let failed = 0;
checks.forEach((check, number) => {
  const ok = check.problems.length === 0;
  console.log(ok ? `ОК: ${number + 1}. ${check.title}` : `ПРОВАЛ: ${number + 1}. ${check.title} (${check.problems.length})`);
  check.problems.slice(0, 4).forEach((problem) => console.log("   " + problem));
  if (!ok) failed += 1;
});
process.exitCode = failed === 0 ? 0 : 1;
