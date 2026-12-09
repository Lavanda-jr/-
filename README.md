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

## 5. Группы и роли
Любой, кто открыл бота, создаёт свою группу («Профиль» → «Создать группу») или вступает по коду. Создатель группы становится админом.
Роли внутри группы: **админ** (всё, плюс участники и код), **редактор** (правит и удаляет любые задания), **участник** (добавляет, правит только свои).
Админ в «Профиле» делится кодом и назначает роли. Данные групп полностью разделены. Старые данные автоматически перенесены в первую группу при запуске (админом в ней станет прежний админ).
