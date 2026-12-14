// Настройки Tailwind CSS 3.4.17 для сборки assets/app.css.
// Значения перенесены без изменений из inline-скрипта index.html (tailwind.config = {...}).
// Пересборка (из корня проекта, программа Tailwind CLI 3.4.17):
//   tailwindcss -c tailwind.config.js -i assets/tailwind-input.css -o assets/app.css --minify
/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./soglasie.html", "./politika.html", "./assets/app.js"],
  theme: {
    extend: {
      colors: {
        cream: "#FAF5EE",
        espresso: "#2B1A0F",
        footer: "#241407",
        terracotta: {
          DEFAULT: "#E2622B",
          hover: "#C74E1F"
        },
        green: "#6B8F5E",
        gold: "#D9A441"
      },
      fontFamily: {
        heading: ["Unbounded", "sans-serif"],
        body: ["Golos Text", "sans-serif"]
      }
    }
  }
};
