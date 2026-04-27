# MCBot Web Controller

เว็บแอปควบคุม Minecraft Bot ผ่านเบราว์เซอร์

## วิธีรันในเครื่อง

```bash
npm install
npm start
```
แล้วเปิด http://localhost:3000

## Deploy บน Railway (ฟรี มีลิงก์จริง)

1. สมัคร https://railway.app (ใช้ GitHub login)
2. กด **New Project** → **Deploy from GitHub repo**
3. อัปโหลดโฟลเดอร์นี้ขึ้น GitHub ก่อน แล้วเลือก repo
4. Railway จะ build และให้ลิงก์ เช่น `https://mcbot-xxx.railway.app`

## Deploy บน Render (ฟรี)

1. สมัคร https://render.com
2. กด **New** → **Web Service**
3. เชื่อม GitHub repo
4. Start Command: `npm start`
5. กด Deploy

> หมายเหตุ: Render เวอร์ชันฟรีจะ sleep หลัง 15 นาทีไม่มีคนใช้

## โครงสร้างไฟล์

```
mcbot-web/
├── server.js       ← Backend (Express + Socket.io + Mineflayer)
├── package.json
├── accounts.json   ← เก็บบัญชีผู้ใช้ (สร้างอัตโนมัติ)
└── public/
    └── index.html  ← หน้าเว็บ
```
