import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Критерий 7: внешние ресурсы и CSP (включая F-19: страница не должна зависеть от CDN).
// Использование: node scripts/test_external_resources.mjs [--selftest]
// --selftest не читает файлы сайта: проверяет сами проверки на встроенных «хорошей» и «испорченных» страницах.
const selftest = process.argv.includes("--selftest");

const isExternal = (url) => /^(https?:)?\/\//i.test(url.trim());
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"))?.slice(1).find((value) => value !== undefined);
const tagsOf = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((match) => match[0]);

// Правила CSP: только свои источники; хэши и nonce допустимы для скриптов и стилей.
function policyProblems(policy, isHeader) {
  const problems = [];
  const directives = new Map(policy.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, ...sources] = part.split(/\s+/);
    return [name.toLowerCase(), sources];
  }));
  for (const [name, sources] of directives) {
    for (const source of sources) {
      const lower = source.toLowerCase();
      if (lower === "'self'" || lower === "'none'") continue;
      if (lower === "data:" && (name === "img-src" || name === "font-src")) continue;
      if (/^'(sha256|sha384|sha512|nonce)-/.test(lower) && (name === "script-src" || name === "style-src")) continue;
      problems.push(`${name}: недопустимый источник ${source}`);
    }
  }
  for (const required of ["default-src", "object-src", "base-uri", "form-action"]) {
    if (!directives.has(required)) problems.push(`нет директивы ${required}`);
  }
  if (directives.has("object-src") && !directives.get("object-src").includes("'none'")) problems.push("object-src должен быть 'none'");
  if (isHeader && !directives.has("frame-ancestors")) problems.push("в заголовке нет frame-ancestors");
  return problems;
}

// Возвращает список проверок с найденными проблемами.
function analyze({ html, htaccess, localScripts }) {
  const blocks = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].map((match) => ({ tag: `<script${match[1]}>`, body: match[2] }));
  const isCode = (tag) => { const type = attr(tag, "type"); return !type || /javascript|module/i.test(type); };
  const styleBodies = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1]);
  const markup = html.replace(/<script\b[\s\S]*?<\/script>/gi, "<script></script>").replace(/<style\b[\s\S]*?<\/style>/gi, "<style></style>");

  const scriptsExternal = blocks.map((block) => attr(block.tag, "src")).filter((src) => src && isExternal(src));

  const linkRels = /\b(stylesheet|preload|preconnect|dns-prefetch|prefetch|modulepreload|icon|apple-touch-icon|manifest)\b/i;
  const stylesExternal = [
    ...tagsOf(markup, "link").filter((tag) => linkRels.test(attr(tag, "rel") ?? "") && isExternal(attr(tag, "href") ?? "")).map((tag) => attr(tag, "href")),
    ...styleBodies.flatMap((body) => [...body.matchAll(/(?:@import\s+(?:url\()?|url\()\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi)].map((match) => match[1])),
  ];

  const mediaExternal = [];
  for (const name of ["img", "source", "video", "audio", "track", "iframe", "embed", "object", "input"]) {
    for (const tag of tagsOf(markup, name)) {
      for (const key of ["src", "data", "poster"]) { const value = attr(tag, key); if (value && isExternal(value)) mediaExternal.push(value); }
      for (const candidate of (attr(tag, "srcset") ?? "").split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean)) if (isExternal(candidate)) mediaExternal.push(candidate);
    }
  }

  const scriptsInline = blocks.filter((block) => !attr(block.tag, "src") && isCode(block.tag)).map((block) => block.body.trim().slice(0, 40).replace(/\s+/g, " "));

  const jsSources = [...blocks.filter((block) => !attr(block.tag, "src") && isCode(block.tag)).map((block) => ({ name: "inline", text: block.body })), ...localScripts];
  const stylesInline = [
    ...styleBodies.map(() => "<style>"),
    ...[...markup.matchAll(/<[a-z][^>]*\sstyle\s*=/gi)].map((match) => match[0].slice(0, 40)),
    ...jsSources.filter((source) => /setAttribute\(\s*["']style["']/.test(source.text)).map((source) => `${source.name}: setAttribute("style")`),
  ];

  // Вызов внешней библиотеки (lucide, tailwind) допустим, только если он защищён проверкой наличия библиотеки.
  const libraryCalls = [];
  for (const source of jsSources) {
    const lines = source.text.split("\n");
    lines.forEach((line, index) => {
      if (/^\s*\/\//.test(line) || !/\b(lucide|tailwind)\b\s*[.[]/.test(line)) return;
      const context = `${lines[index - 1] ?? ""}\n${line}`;
      if (!/typeof\s+(lucide|tailwind)|window\.(lucide|tailwind)|\b(lucide|tailwind)\s*(&&|\?\.)/.test(context)) libraryCalls.push(`${source.name}:${index + 1}: ${line.trim().slice(0, 50)}`);
    });
  }

  const metaTag = tagsOf(markup, "meta").find((tag) => /content-security-policy/i.test(attr(tag, "http-equiv") ?? ""));
  const metaPolicy = metaTag ? attr(metaTag, "content") ?? "" : null;
  const headerMatch = htaccess.match(/Header\s+(?:always\s+)?(?:set|add)\s+Content-Security-Policy\s+"((?:[^"\\]|\\.)*)"/i);
  const headerPolicy = headerMatch ? headerMatch[1].replace(/\\"/g, '"') : null;
  const cspMissing = [metaPolicy === null ? "нет <meta http-equiv=\"Content-Security-Policy\"> в index.html" : null, headerPolicy === null ? "нет заголовка Content-Security-Policy в .htaccess" : null].filter(Boolean);
  const cspWeak = [
    ...(metaPolicy === null ? [] : policyProblems(metaPolicy, false).map((problem) => `meta: ${problem}`)),
    ...(headerPolicy === null ? [] : policyProblems(headerPolicy, true).map((problem) => `заголовок: ${problem}`)),
    ...(metaPolicy === null && headerPolicy === null ? ["политика не найдена"] : []),
  ];

  // Иконки встроены в страницу: ни одного data-lucide, и каждая <use href="#…"> ведёт на существующий <symbol>.
  const symbols = new Set([...markup.matchAll(/<symbol\b[^>]*\sid\s*=\s*"([^"]+)"/gi)].map((match) => match[1]));
  const lucideTags = [...markup.matchAll(/\sdata-lucide\s*=/g)].length;
  const iconProblems = [
    ...(lucideTags ? [`тегов с data-lucide: ${lucideTags}`] : []),
    ...tagsOf(markup, "use").map((tag) => attr(tag, "href") ?? attr(tag, "xlink:href") ?? "").filter((href) => !href.startsWith("#") || !symbols.has(href.slice(1))).map((href) => `<use href="${href}"> без <symbol>`),
  ];
  return [
    { title: "скрипты только свои (нет <script src> на чужие домены)", problems: scriptsExternal },
    { title: "стили и шрифты только свои (нет <link>, @import, url() на чужие домены)", problems: stylesExternal },
    { title: "изображения и медиа только свои (img, source, srcset, video, iframe…)", problems: mediaExternal },
    { title: "нет inline-скриптов (блоков <script> без src)", problems: scriptsInline },
    { title: "нет inline-стилей (<style>, style=\"…\")", problems: stylesInline },
    { title: "вызовы внешних библиотек защищены или отсутствуют (lucide, tailwind; F-19)", problems: libraryCalls },
    { title: "CSP задана метатегом в index.html и заголовком в .htaccess", problems: cspMissing },
    { title: "CSP строгая: только 'self', без 'unsafe-inline' и 'unsafe-eval', есть object-src, base-uri, form-action", problems: cspWeak },
    { title: "иконки встроены в страницу (нет data-lucide, каждая <use> ведёт на свой <symbol>)", problems: iconProblems },
  ];
}

let failed = 0;
function report(checks) {
  checks.forEach((check, index) => {
    const ok = check.problems.length === 0;
    console.log(ok ? `ОК: ${index + 1}. ${check.title}` : `ПРОВАЛ: ${index + 1}. ${check.title} (${check.problems.length})`);
    check.problems.slice(0, 4).forEach((problem) => console.log("   " + problem));
    if (!ok) failed += 1;
  });
}

if (!selftest) {
  const html = readFileSync("index.html", "utf8");
  const htaccess = existsSync(".htaccess") ? readFileSync(".htaccess", "utf8") : "";
  // Свои скрипты из <script src> читаем с диска; готовые минифицированные библиотеки (*.min.js) не проверяем.
  const localScripts = [...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*"([^"]+)"/gi)].map((match) => match[1]).filter((src) => !isExternal(src) && !/\.min\.js$/i.test(src) && existsSync(src))
    .map((src) => ({ name: src, text: readFileSync(join(".", src), "utf8") }));
  report(analyze({ html, htaccess, localScripts }));
} else {
  // Самопроверка: «хорошая» страница зелёная; каждая порча краснеет ровно в своей проверке.
  const cspMeta = "default-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
  const good = {
    html: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${cspMeta}"><link rel="stylesheet" href="assets/app.css"></head><body><svg width="0" height="0"><symbol id="i-check"><path d="M20 6 9 17l-5-5"/></symbol></svg><svg><use href="#i-check"/></svg><img src="assets/a.webp"><script src="assets/app.js"></script></body></html>`,
    htaccess: `Header always set Content-Security-Policy "${cspMeta}; frame-ancestors 'none'"`,
    localScripts: [{ name: "assets/app.js", text: "if (window.lucide) {\n  lucide.createIcons();\n}\n" }],
  };
  const withHtml = (change) => ({ ...good, html: change(good.html) });
  const variants = [
    ["хорошая страница", good, []],
    ["чужой скрипт", withHtml((h) => h.replace("</body>", '<script src="https://cdn.example/x.js"></script></body>')), [1]],
    ["чужой стиль или шрифт", withHtml((h) => h.replace("</head>", '<link rel="stylesheet" href="https://fonts.example/css"></head>')), [2]],
    ["чужая картинка", withHtml((h) => h.replace("</body>", '<img src="https://images.example/a.jpg"></body>')), [3]],
    ["inline-скрипт", withHtml((h) => h.replace("</body>", "<script>var a = 1;</script></body>")), [4]],
    ["inline-стиль", withHtml((h) => h.replace("</body>", '<div style="color:red"></div></body>')), [5]],
    ["незащищённый вызов lucide", { ...good, localScripts: [{ name: "assets/app.js", text: "lucide.createIcons();\n" }] }, [6]],
    ["нет метатега CSP", withHtml((h) => h.replace(/<meta[^>]+>/, "")), [7]],
    ["нет заголовка CSP", { ...good, htaccess: "Options -Indexes\n" }, [7]],
    ["слабая CSP в метатеге", withHtml((h) => h.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline';")), [8]],
    ["остался тег data-lucide", withHtml((h) => h.replace("</body>", '<i data-lucide="check"></i></body>')), [9]],
    ["<use> без <symbol>", withHtml((h) => h.replace("</body>", '<svg><use href="#i-missing"/></svg></body>')), [9]],
  ];
  for (const [label, page, expected] of variants) {
    const red = analyze(page).map((check, index) => (check.problems.length ? index + 1 : null)).filter(Boolean);
    const ok = JSON.stringify(red) === JSON.stringify(expected);
    console.log(ok ? `ОК: самопроверка «${label}»: ${expected.length ? `краснеет проверка ${expected.join(", ")}` : "все 9 проверок зелёные"}` : `ПРОВАЛ: самопроверка «${label}»: краснеют проверки [${red.join(", ")}], ожидали [${expected.join(", ")}]`);
    if (!ok) failed += 1;
  }
}
process.exitCode = failed === 0 ? 0 : 1;
