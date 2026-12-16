import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Инструкции для людей и ИИ-помощников (README, CLAUDE.md, Copilot, SKILL.md) не должны требовать то, что запрещает критерий 7.
// Запускать из корня репозитория. Использование: node scripts/test_instructions.mjs [--break=lucide-cdn|tailwind-cdn|google-fonts|unsplash|order-mode-file]
const breakName = process.argv.slice(2).find((arg) => arg.startsWith("--break="))?.slice("--break=".length);

let failed = 0;
function check(name, ok) {
  console.log(ok ? `ОК: ${name}` : `ПРОВАЛ: ${name}`);
  if (!ok) failed += 1;
}

// Все файлы SKILL.md внутри каталога (с вложенными папками).
function skillFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return skillFiles(path);
    return name === "SKILL.md" ? [path] : [];
  });
}

const fixed = ["README.md", "CLAUDE.md", ".github/copilot-instructions.md"];
const skills = [...skillFiles(".github/skills"), ...skillFiles(".claude/skills")];
const texts = [...fixed, ...skills].filter((path) => existsSync(path)).map((path) => ({ path, text: readFileSync(path, "utf8") }));
if (breakName === "lucide-cdn" && texts.length) texts[0].text += "\n- Lucide Icons через CDN.\n";
if (breakName === "tailwind-cdn" && texts.length) texts[0].text += "\n- Tailwind CSS через CDN.\n";
if (breakName === "google-fonts" && texts.length) texts[0].text += "\n- Подключать Google Fonts.\n";
if (breakName === "unsplash" && texts.length) texts[0].text += "\n- Брать фото с Unsplash по прямому адресу.\n";

check(`найдены файлы инструкций (README, CLAUDE.md, copilot-instructions, SKILL.md): ${texts.length}`, fixed.every((path) => texts.some((item) => item.path === path)) && skills.length > 0);

// Правило: иконки не подключаются через CDN и не требуют lucide.createIcons().
const lucideHits = texts.flatMap((item) => item.text.split("\n").map((line, index) => ({ item, line, number: index + 1 }))
  .filter(({ line }) => /lucide\.createIcons|lucide[^\n]{0,40}CDN|unpkg\.com/i.test(line))
  .map(({ item: file, line, number }) => `${file.path}:${number}: ${line.trim().slice(0, 70)}`));
check(`инструкции не требуют иконки через CDN и lucide.createIcons(): ${lucideHits.length} упоминаний`, lucideHits.length === 0);
lucideHits.slice(0, 6).forEach((hit) => console.log("  " + hit));

// Правило: Tailwind не подключается через CDN (Play CDN собирает стили в браузере и ломает строгую CSP).
const tailwindHits = texts.flatMap((item) => item.text.split("\n").map((line, index) => ({ item, line, number: index + 1 }))
  .filter(({ line }) => /tailwind[^\n]{0,40}через\s+(Play\s+)?CDN|cdn\.tailwindcss\.com/i.test(line))
  .map(({ item: file, line, number }) => `${file.path}:${number}: ${line.trim().slice(0, 70)}`));
check(`инструкции не требуют Tailwind через CDN: ${tailwindHits.length} упоминаний`, tailwindHits.length === 0);
tailwindHits.slice(0, 6).forEach((hit) => console.log("  " + hit));

// Правило: шрифты не подключаются с Google Fonts (запросы к fonts.googleapis.com и fonts.gstatic.com запрещает критерий 7).
const fontHits = texts.flatMap((item) => item.text.split("\n").map((line, index) => ({ item, line, number: index + 1 }))
  .filter(({ line }) => /(?<!без\s)Google\s+Fonts|fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(line))
  .map(({ item: file, line, number }) => `${file.path}:${number}: ${line.trim().slice(0, 70)}`));
check(`инструкции не требуют шрифты с Google Fonts: ${fontHits.length} упоминаний`, fontHits.length === 0);
fontHits.slice(0, 6).forEach((hit) => console.log("  " + hit));

// Правило: фото лежат в assets/img/, а не подключаются с Unsplash (запросы к images.unsplash.com запрещает критерий 7).
const photoHits = texts.flatMap((item) => item.text.split("\n").map((line, index) => ({ item, line, number: index + 1 }))
  .filter(({ line }) => /(?<!без\s)Unsplash|images\.unsplash\.com/i.test(line))
  .map(({ item: file, line, number }) => `${file.path}:${number}: ${line.trim().slice(0, 70)}`));
check(`инструкции не требуют фото с Unsplash: ${photoHits.length} упоминаний`, photoHits.length === 0);
photoHits.slice(0, 6).forEach((hit) => console.log("  " + hit));

// Правило (F-26): файл, названный в README рядом с ORDER_MODE, должен реально содержать это объявление.
const readme = texts.find((item) => item.path === "README.md");
if (breakName === "order-mode-file" && readme) readme.text = readme.text.replaceAll("`assets/app.js`", "`index.html`");
const namedFiles = new Set();
if (readme) {
  // Две формы записи: «ORDER_MODE ... в `файл`» и «в `файл` ... заменить `const ORDER_MODE`».
  for (const match of readme.text.matchAll(/ORDER_MODE[^`\n]*`\s+в\s+`([^`\n]+)`/g)) namedFiles.add(match[1]);
  for (const match of readme.text.matchAll(/в\s+`([^`\n]+)`[^`\n]*заменить\s+`const ORDER_MODE/g)) namedFiles.add(match[1]);
}
const orderModeBad = [...namedFiles].filter((file) => !existsSync(file) || !/const\s+ORDER_MODE\s*=/.test(readFileSync(file, "utf8")));
check(`README называет файл с ORDER_MODE, и этот файл содержит объявление: ${[...namedFiles].join(", ") || "файл не назван"}`, namedFiles.size > 0 && orderModeBad.length === 0);
orderModeBad.forEach((file) => console.log("  нет объявления const ORDER_MODE в: " + file));

process.exitCode = failed === 0 ? 0 : 1;
