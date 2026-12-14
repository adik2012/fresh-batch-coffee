import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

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
// page: имя страницы; reportHeader: сообщать ли о заголовке CSP (один раз на сайт, а не на каждую страницу).
function analyze({ page = "index.html", html, htaccess, localScripts, localStyles, fileExists, reportHeader = true }) {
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
  const cspMissing = [metaPolicy === null ? "нет <meta http-equiv=\"Content-Security-Policy\">" : null, headerPolicy === null && reportHeader ? "нет заголовка Content-Security-Policy в .htaccess" : null].filter(Boolean);
  const cspWeak = [
    ...(metaPolicy === null ? [] : policyProblems(metaPolicy, false).map((problem) => `meta: ${problem}`)),
    ...(headerPolicy === null || !reportHeader ? [] : policyProblems(headerPolicy, true).map((problem) => `заголовок: ${problem}`)),
    ...(metaPolicy === null && headerPolicy === null ? ["политика не найдена"] : []),
  ];

  // Иконки встроены в страницу: ни одного data-lucide, и каждая <use href="#…"> ведёт на существующий <symbol>.
  const symbols = new Set([...markup.matchAll(/<symbol\b[^>]*\sid\s*=\s*"([^"]+)"/gi)].map((match) => match[1]));
  const lucideTags = [...markup.matchAll(/\sdata-lucide\s*=/g)].length;
  const iconProblems = [
    ...(lucideTags ? [`тегов с data-lucide: ${lucideTags}`] : []),
    ...tagsOf(markup, "use").map((tag) => attr(tag, "href") ?? attr(tag, "xlink:href") ?? "").filter((href) => !href.startsWith("#") || !symbols.has(href.slice(1))).map((href) => `<use href="${href}"> без <symbol>`),
  ];
  // Свои файлы, на которые ссылается страница, должны существовать (опечатка в имени картинки не краснит остальные проверки).
  // Относительный путь в разметке считается от корня сайта; url() в CSS считается от папки самого CSS-файла.
  const localRef = (ref) => {
    if (isExternal(ref) || /^(data|mailto|tel|javascript|blob):/i.test(ref.trim())) return null;
    const clean = ref.trim().split(/[?#]/)[0];
    return clean || null;
  };
  const refs = [];
  for (const name of ["img", "source", "video", "audio", "track", "embed", "object", "input"]) {
    for (const tag of tagsOf(markup, name)) {
      for (const key of ["src", "data", "poster"]) { const value = attr(tag, key); if (value) refs.push([`<${name} ${key}>`, value]); }
      for (const candidate of (attr(tag, "srcset") ?? "").split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean)) refs.push([`<${name} srcset>`, candidate]);
    }
  }
  for (const tag of tagsOf(markup, "link")) if (linkRels.test(attr(tag, "rel") ?? "") && attr(tag, "href")) refs.push(["<link href>", attr(tag, "href")]);
  for (const block of blocks) if (attr(block.tag, "src")) refs.push(["<script src>", attr(block.tag, "src")]);
  const fileProblems = [];
  const seen = new Set();
  const consider = (where, resolved) => {
    const key = `${where}|${resolved}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (!fileExists(resolved)) fileProblems.push(`${where}: нет файла ${resolved}`);
  };
  for (const [where, ref] of refs) { const local = localRef(ref); if (local) consider(where, posix.normalize(local)); }
  for (const style of localStyles) {
    for (const match of style.text.matchAll(/url\(\s*["']?([^"')\s]+)/gi)) {
      const local = localRef(match[1]);
      if (local) consider(`${style.name} url()`, posix.normalize(posix.join(posix.dirname(style.name), local)));
    }
  }

  // Политика в метатеге и в заголовке должна быть одной и той же (frame-ancestors работает только в заголовке, её не сравниваем).
  const policyMap = (policy) => new Map(policy.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, ...sources] = part.split(/\s+/);
    return [name.toLowerCase(), sources.map((source) => source.toLowerCase()).sort().join(" ")];
  }).filter(([name]) => name !== "frame-ancestors"));
  const policyDrift = [];
  if (metaPolicy !== null && headerPolicy !== null) {
    const fromMeta = policyMap(metaPolicy);
    const fromHeader = policyMap(headerPolicy);
    for (const [name, sources] of fromMeta) {
      if (!fromHeader.has(name)) policyDrift.push(`${name}: есть в метатеге, нет в заголовке`);
      else if (fromHeader.get(name) !== sources) policyDrift.push(`${name}: в метатеге «${sources}», в заголовке «${fromHeader.get(name)}»`);
    }
    for (const name of fromHeader.keys()) if (!fromMeta.has(name)) policyDrift.push(`${name}: есть в заголовке, нет в метатеге`);
  }

  return [
    { title: "скрипты только свои (нет <script src> на чужие домены)", problems: scriptsExternal },
    { title: "стили и шрифты только свои (нет <link>, @import, url() на чужие домены)", problems: stylesExternal },
    { title: "изображения и медиа только свои (img, source, srcset, video, iframe…)", problems: mediaExternal },
    { title: "нет inline-скриптов (блоков <script> без src)", problems: scriptsInline },
    { title: "нет inline-стилей (<style>, style=\"…\")", problems: stylesInline },
    { title: "вызовы внешних библиотек защищены или отсутствуют (lucide, tailwind; F-19)", problems: libraryCalls },
    { title: "CSP задана метатегом в каждой странице .html и заголовком в .htaccess", problems: cspMissing },
    { title: "CSP строгая: только 'self', без 'unsafe-inline' и 'unsafe-eval', есть object-src, base-uri, form-action", problems: cspWeak },
    { title: "иконки встроены в страницу (нет data-lucide, каждая <use> ведёт на свой <symbol>)", problems: iconProblems },
    { title: "свои файлы, на которые ссылается страница (img, link, script, url() в CSS), существуют", problems: fileProblems },
    { title: "политика в метатеге и в заголовке совпадают (кроме frame-ancestors)", problems: policyDrift },
  ];
}

// Несколько страниц: проверки те же, проблемы собираются по всем страницам с именем страницы в начале.
function analyzeAll(pages) {
  const results = pages.map((input) => ({ page: input.page, checks: analyze(input) }));
  return results[0].checks.map((check, index) => ({
    title: check.title,
    problems: results.flatMap((result) => result.checks[index].problems.map((problem) => `${result.page}: ${problem}`)),
  }));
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
  const htaccess = existsSync(".htaccess") ? readFileSync(".htaccess", "utf8") : "";
  // Все страницы сайта: index.html и любые другие .html в корне (политика, согласие и т. д.).
  const pageNames = ["index.html", ...readdirSync(".").filter((name) => /\.html$/i.test(name) && name !== "index.html").sort()];
  const pages = pageNames.map((page, index) => {
    const html = readFileSync(page, "utf8");
    // Свои скрипты из <script src> читаем с диска; готовые минифицированные библиотеки (*.min.js) не проверяем.
    const localScripts = [...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*"([^"]+)"/gi)].map((match) => match[1]).filter((src) => !isExternal(src) && !/\.min\.js$/i.test(src) && existsSync(src))
      .map((src) => ({ name: src, text: readFileSync(join(".", src), "utf8") }));
    // Свои таблицы стилей из <link rel="stylesheet"> читаем с диска, чтобы проверить их url().
    const localStyles = [...html.matchAll(/<link\b[^>]*>/gi)].map((match) => match[0])
      .filter((tag) => /\bstylesheet\b/i.test(attr(tag, "rel") ?? "") && attr(tag, "href") && !isExternal(attr(tag, "href")) && existsSync(attr(tag, "href")))
      .map((tag) => ({ name: attr(tag, "href"), text: readFileSync(join(".", attr(tag, "href")), "utf8") }));
    return { page, html, htaccess, localScripts, localStyles, fileExists: (path) => existsSync(join(".", path)), reportHeader: index === 0 };
  });
  report(analyzeAll(pages));
} else {
  // Самопроверка: «хорошая» страница зелёная; каждая порча краснеет ровно в своей проверке.
  const cspMeta = "default-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
  const good = {
    page: "index.html",
    html: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${cspMeta}"><link rel="stylesheet" href="assets/app.css"></head><body><svg width="0" height="0"><symbol id="i-check"><path d="M20 6 9 17l-5-5"/></symbol></svg><svg><use href="#i-check"/></svg><img src="assets/a.webp"><script src="assets/app.js"></script></body></html>`,
    htaccess: `Header always set Content-Security-Policy "${cspMeta}; frame-ancestors 'none'"`,
    localScripts: [{ name: "assets/app.js", text: "if (window.lucide) {\n  lucide.createIcons();\n}\n" }],
    localStyles: [{ name: "assets/app.css", text: ".hero{background-image:url(img/ok.webp)}@font-face{src:url(fonts/f.woff2) format(\"woff2\")}" }],
    fileExists: (path) => ["assets/app.css", "assets/app.js", "assets/a.webp", "assets/img/ok.webp", "assets/fonts/f.woff2"].includes(path),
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
    ["слабая CSP в метатеге (заголовок строгий)", withHtml((h) => h.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline';")), [8, 11]],
    ["слабая CSP в обеих копиях", { ...withHtml((h) => h.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline';")), htaccess: good.htaccess.replace("default-src 'self';", "default-src 'self'; script-src 'self' 'unsafe-inline';") }, [8]],
    ["остался тег data-lucide", withHtml((h) => h.replace("</body>", '<i data-lucide="check"></i></body>')), [9]],
    ["<use> без <symbol>", withHtml((h) => h.replace("</body>", '<svg><use href="#i-missing"/></svg></body>')), [9]],
    ["картинка без файла", withHtml((h) => h.replace("assets/a.webp", "assets/gone.webp")), [10]],
    ["url() в CSS без файла", { ...good, localStyles: [{ name: "assets/app.css", text: ".hero{background-image:url(img/gone.webp)}" }] }, [10]],
    ["в заголовке нет font-src", { ...good, htaccess: good.htaccess.replace("font-src 'self'; ", "") }, [11]],
    ["лишняя директива в метатеге", withHtml((h) => h.replace("object-src 'none';", "object-src 'none'; connect-src 'self';")), [11]],
    // Несколько страниц: вторая страница проверяется теми же правилами.
    ["две страницы, обе хорошие", [good, { ...good, page: "politika.html", reportHeader: false }], []],
    ["вторая страница: inline-скрипт", [good, { ...good, page: "politika.html", reportHeader: false, html: good.html.replace("</body>", "<script>var a = 1;</script></body>") }], [4]],
    ["вторая страница: нет метатега CSP", [good, { ...good, page: "politika.html", reportHeader: false, html: good.html.replace(/<meta[^>]+>/, "") }], [7]],
    ["вторая страница: метатег не совпадает с заголовком", [good, { ...good, page: "politika.html", reportHeader: false, html: good.html.replace("font-src 'self'; ", "") }], [11]],
  ];
  for (const [label, page, expected] of variants) {
    const red = (Array.isArray(page) ? analyzeAll(page) : analyze(page)).map((check, index) => (check.problems.length ? index + 1 : null)).filter(Boolean);
    const ok = JSON.stringify(red) === JSON.stringify(expected);
    console.log(ok ? `ОК: самопроверка «${label}»: ${expected.length ? `краснеет проверка ${expected.join(", ")}` : "все 11 проверок зелёные"}` : `ПРОВАЛ: самопроверка «${label}»: краснеют проверки [${red.join(", ")}], ожидали [${expected.join(", ")}]`);
    if (!ok) failed += 1;
  }
}
process.exitCode = failed === 0 ? 0 : 1;
