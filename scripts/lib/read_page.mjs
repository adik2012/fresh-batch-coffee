import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Читает страницу и её основной скрипт.
// Новая раскладка: <script src="assets/app.js"> в index.html, код лежит в assets/app.js.
// Старая раскладка (скрипт внутри index.html): js совпадает с html, это нужно, чтобы тесты
// можно было запускать на старых версиях страницы: node scripts/test_X.mjs путь/к/старому/index.html
// html    разметка index.html
// js      код основного скрипта
// all     html и js вместе (для тестов, которым нужна и разметка, и код)
// jsPath  путь к assets/app.js или null, если скрипт внутри index.html
export function readPage(htmlPath) {
  const html = readFileSync(htmlPath, "utf8");
  const link = html.match(/<script\b[^>]*\ssrc\s*=\s*"(assets\/app\.js)"/i);
  if (!link) return { html, js: html, all: html, jsPath: null };
  const jsPath = join(dirname(htmlPath), link[1]);
  const js = readFileSync(jsPath, "utf8");
  return { html, js, all: html + "\n" + js, jsPath };
}
