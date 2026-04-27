const express = require('express')
const http = require('http')
const { Server } = require('socket.io')
const mineflayer = require('mineflayer')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const app = express()
const server = http.createServer(app)
const io = new Server(server)

const PORT = process.env.PORT || 3000
const ACCOUNTS_FILE = path.join(__dirname, 'accounts.json')

// ---- Static files ----
app.use(express.static(path.join(__dirname, 'public')))

// ---- Account helpers ----
function loadAccounts() {
  try {
    if (fs.existsSync(ACCOUNTS_FILE)) return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'))
  } catch (e) {}
  return { users: [] }
}

function saveAccounts(data) {
  try { fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(data, null, 2)) } catch (e) {}
}

function hashPassword(pwd) {
  return crypto.createHash('sha256').update(pwd + 'mcbot_salt_2025').digest('hex')
}

let accountData = loadAccounts()

// session: socketId -> username
const sessions = {}

// bot per socket
const bots = {}

// ---- Socket.io ----
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id)

  // ---- Auth ----
  socket.on('auth:check', () => {
    const user = sessions[socket.id] || null
    socket.emit('auth:status', { user })
  })

  socket.on('auth:register', ({ username, password }) => {
    if (!username || !password) return socket.emit('auth:result', { ok: false, msg: 'กรุณากรอกข้อมูลให้ครบ' })
    if (username.length < 3) return socket.emit('auth:result', { ok: false, msg: 'ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร' })
    if (password.length < 4) return socket.emit('auth:result', { ok: false, msg: 'รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร' })
    if (!/^[a-zA-Z0-9_]+$/.test(username)) return socket.emit('auth:result', { ok: false, msg: 'ชื่อผู้ใช้ใช้ได้เฉพาะ a-z, 0-9, _' })
    if (accountData.users.find(u => u.username === username))
      return socket.emit('auth:result', { ok: false, msg: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' })
    accountData.users.push({ username, password: hashPassword(password), createdAt: Date.now() })
    saveAccounts(accountData)
    sessions[socket.id] = username
    socket.emit('auth:result', { ok: true, username })
  })

  socket.on('auth:login', ({ username, password }) => {
    const user = accountData.users.find(u => u.username === username && u.password === hashPassword(password))
    if (!user) return socket.emit('auth:result', { ok: false, msg: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' })
    sessions[socket.id] = username
    socket.emit('auth:result', { ok: true, username })
  })

  socket.on('auth:logout', () => {
    delete sessions[socket.id]
    socket.emit('auth:status', { user: null })
  })

  socket.on('auth:list', () => {
    socket.emit('auth:list', accountData.users.map(u => u.username))
  })

  socket.on('auth:switch', ({ username, password }) => {
    const user = accountData.users.find(u => u.username === username && u.password === hashPassword(password))
    if (!user) return socket.emit('auth:switch:result', { ok: false, msg: 'รหัสผ่านไม่ถูกต้อง' })
    sessions[socket.id] = username
    socket.emit('auth:switch:result', { ok: true, username })
  })

  // ---- Bot ----
  socket.on('bot:connect', (config) => {
    if (!sessions[socket.id]) return socket.emit('bot:status', { status: 'error', reason: 'กรุณาเข้าสู่ระบบก่อน' })
    if (bots[socket.id]) return

    try {
      const bot = mineflayer.createBot({
        host: config.host,
        port: parseInt(config.port) || 25565,
        username: config.username,
        version: config.version || false,
        checkTimeoutInterval: 30000
      })

      bots[socket.id] = bot

      bot._client.on('error', (err) => console.warn('Packet error:', err.message))

      bot.once('spawn', () => {
        socket.emit('bot:status', { status: 'online', username: bot.username })
        sendPlayers(socket, bot)
      })

      bot._client.on('player_info', () => sendPlayers(socket, bot))
      bot.on('playerJoined', () => sendPlayers(socket, bot))
      bot.on('playerLeft', () => sendPlayers(socket, bot))

      bot.on('chat', (username, message) => {
        socket.emit('bot:chat', { username, message })
      })

      bot.on('health', () => {
        socket.emit('bot:stats', {
          health: bot.health,
          food: bot.food,
          pos: bot.entity
            ? `${Math.floor(bot.entity.position.x)}, ${Math.floor(bot.entity.position.y)}, ${Math.floor(bot.entity.position.z)}`
            : '---'
        })
        sendPlayers(socket, bot)
      })

      bot.on('kicked', (reason) => {
        socket.emit('bot:status', { status: 'kicked', reason })
        delete bots[socket.id]
      })

      bot.on('error', (err) => {
        if (err.message && err.message.includes('Chunk size')) return
        socket.emit('bot:status', { status: 'error', reason: err.message })
        delete bots[socket.id]
      })

      bot.on('end', () => {
        socket.emit('bot:status', { status: 'offline' })
        delete bots[socket.id]
      })

    } catch (e) {
      socket.emit('bot:status', { status: 'error', reason: e.message })
      delete bots[socket.id]
    }
  })

  socket.on('bot:disconnect', () => {
    const bot = bots[socket.id]
    if (bot) { try { bot.quit() } catch (e) {} delete bots[socket.id] }
  })

  socket.on('bot:chat', (msg) => {
    const bot = bots[socket.id]
    if (!bot) return
    try { bot.chat(msg) } catch (e) {
      try { bot._client.write('chat', { message: msg }) } catch (e2) {}
    }
  })

  socket.on('bot:move', (dir) => {
    const bot = bots[socket.id]
    if (!bot) return
    const moves = { forward: 'forward', back: 'back', left: 'left', right: 'right' }
    if (moves[dir]) {
      bot.setControlState(moves[dir], true)
      setTimeout(() => bot && bot.setControlState(moves[dir], false), 1000)
    }
    if (dir === 'jump' && bot.entity) {
      bot.setControlState('jump', true)
      setTimeout(() => bot && bot.setControlState('jump', false), 200)
    }
  })

  socket.on('bot:attack', () => {
    const bot = bots[socket.id]
    if (bot) { const e = bot.nearestEntity(); if (e) bot.attack(e) }
  })

  socket.on('bot:look', () => {
    const bot = bots[socket.id]
    if (bot && bot.entity) bot.look(bot.entity.yaw + Math.PI / 2, 0)
  })

  socket.on('disconnect', () => {
    const bot = bots[socket.id]
    if (bot) { try { bot.quit() } catch (e) {} delete bots[socket.id] }
    delete sessions[socket.id]
    console.log('Client disconnected:', socket.id)
  })
})

function sendPlayers(socket, bot) {
  try {
    const count = Object.keys(bot.players || {}).length
    const max = (bot.game && bot.game.maxPlayers) ? bot.game.maxPlayers : 100
    socket.emit('bot:players', { count, max })
  } catch (e) {}
}

server.listen(PORT, () => {
  console.log(`MCBot Web running at http://localhost:${PORT}`)
})
