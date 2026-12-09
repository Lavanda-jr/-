# Дневник ДЗ — Telegram Mini App

## 1. Бот
1. @BotFather → `/newbot` → получите токен (храните только в `.env`).
2. Узнайте свой Telegram ID у @userinfobot — это будущий администратор.

## 2. Локальный запуск
```bash
cp .env.example .env        # заполните BOT_TOKEN, DATABASE_URL, ADMIN_TG_IDS
cd server && npm i && npm run migrate
cd ../client && npm i && npm run build
cd ../server && npm start   # http://localhost:3000
```
Telegram требует HTTPS: в отдельном терминале `npx cloudflared tunnel --url http://localhost:3000` (или ngrok) и используйте выданный https-адрес.

## 3. Подключение Mini App
@BotFather → `/mybots` → бот → *Bot Settings* → *Menu Button* → *Configure menu button* → вставьте https-адрес и название «Дневник».
(Либо `/newapp` для прямой ссылки t.me/бот/приложение.)

## 4. Деплой (Render + Neon, бесплатно)
1. Создайте базу на neon.tech, скопируйте строку подключения → `DATABASE_URL` (и `PGSSL=true`).
2. Залейте проект на GitHub (`.env` в репозиторий не попадёт — он в `.gitignore`).
3. Render → New Web Service → ваш репозиторий:
   - Build: `npm run build`
   - Start: `npm start`
   - Environment: все переменные из `.env.example`.
4. Миграция выполняется автоматически при старте (Start: `cd server && npm run migrate && npm start`).
5. Адрес сервиса (https://…onrender.com) вставьте в BotFather (п. 3).

## 5. Первый администратор
Впишите свой Telegram ID в `ADMIN_TG_IDS` (несколько — через запятую) и перезапустите сервер. При первом открытии приложения вы станете админом.

## 6. Доступ для группы
Админ открывает «Профиль» → блок «Код приглашения» → «Поделиться» и отправляет код в чат группы вместе со ссылкой на бота. Участник открывает бота, нажимает кнопку меню и вводит код. «Новый код» отключает старый для новых участников. Переменная `BOT_USERNAME` (имя бота без @) добавляет в «Поделиться» ссылку на бота.
