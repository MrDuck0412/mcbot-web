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

function genToken() {
  return crypto.randomBytes(32).toString('hex')
}

let accountData = loadAccounts()

// token -> username (ใช้ข้ามการเชื่อมต่อได้)
const tokenStore = {}

// bot per token (ไม่ใช่ per socket)
const bots = {}

// ---- Socket.io ----
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id)

  function getUser() {
    const token = socket._token
    return token ? tokenStore[token] : null
  }

  // ---- Auth ----
  // client ส่ง token มาเพื่อ restore session
  socket.on('auth:restore', (token) => {
    if (token && tokenStore[token]) {
      socket._token = token
      socket.emit('auth:status', { user: tokenStore[token], token })
    } else {
      socket.emit('auth:status', { user: null })
    }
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

    const token = genToken()
    tokenStore[token] = username
    socket._token = token
    socket.emit('auth:result', { ok: true, username, token })
  })

  socket.on('auth:login', ({ username, password }) => {
    const user = accountData.users.find(u => u.username === username && u.password === hashPassword(password))
    if (!user) return socket.emit('auth:result', { ok: false, msg: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' })

    const token = genToken()
    tokenStore[token] = username
    socket._token = token
    socket.emit('auth:result', { ok: true, username, token })
  })

  socket.on('auth:logout', () => {
    const token = socket._token
    if (token) delete tokenStore[token]
    socket._token = null
    socket.emit('auth:status', { user: null })
  })

  socket.on('auth:list', () => {
    socket.emit('auth:list', accountData.users.map(u => u.username))
  })

  socket.on('auth:switch', ({ username, password }) => {
    const user = accountData.users.find(u => u.username === username && u.password === hashPassword(password))
    if (!user) return socket.emit('auth:switch:result', { ok: false, msg: 'รหัสผ่านไม่ถูกต้อง' })

    const oldToken = socket._token
    if (oldToken) delete tokenStore[oldToken]

    const token = genToken()
    tokenStore[token] = username
    socket._token = token
    socket.emit('auth:switch:result', { ok: true, username, token })
  })

  // ---- Bot ----
  socket.on('bot:connect', (config) => {
    const user = getUser()
    if (!user) return socket.emit('bot:status', { status: 'error', reason: 'กรุณาเข้าสู่ระบบก่อน' })

    const token = socket._token
    if (bots[token]) return

    try {
      const bot = mineflayer.createBot({
        host: config.host,
        port: parseInt(config.port) || 25565,
        username: config.username,
        version: config.version || false,
        checkTimeoutInterval: 30000
      })

      bots[token] = bot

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
        delete bots[token]
      })

      bot.on('error', (err) => {
        if (err.message && err.message.includes('Chunk size')) return
        socket.emit('bot:status', { status: 'error', reason: err.message })
        delete bots[token]
      })

      bot.on('end', () => {
        socket.emit('bot:status', { status: 'offline' })
        delete bots[token]
      })

    } catch (e) {
      socket.emit('bot:status', { status: 'error', reason: e.message })
      delete bots[token]
    }
  })

  socket.on('bot:disconnect', () => {
    const token = socket._token
    const bot = bots[token]
    if (bot) { try { bot.quit() } catch (e) {} delete bots[token] }
  })

  socket.on('bot:chat', (msg) => {
    const bot = bots[socket._token]
    if (!bot) return
    try { bot.chat(msg) } catch (e) {
      try { bot._client.write('chat', { message: msg }) } catch (e2) {}
    }
  })

  socket.on('bot:move', (dir) => {
    const bot = bots[socket._token]
    if (!bot) return
    if (['forward','back','left','right'].includes(dir)) {
      bot.setControlState(dir, true)
      setTimeout(() => bot && bot.setControlState(dir, false), 1000)
    }
    if (dir === 'jump' && bot.entity) {
      bot.setControlState('jump', true)
      setTimeout(() => bot && bot.setControlState('jump', false), 200)
    }
  })

  socket.on('bot:attack', () => {
    const bot = bots[socket._token]
    if (bot) { const e = bot.nearestEntity(); if (e) bot.attack(e) }
  })

  socket.on('bot:look', () => {
    const bot = bots[socket._token]
    if (bot && bot.entity) bot.look(bot.entity.yaw + Math.PI / 2, 0)
  })

  socket.on('disconnect', () => {
    // ไม่ลบ bot เมื่อ disconnect เพราะ token ยังใช้ได้
    // bot จะอยู่จนกว่าจะกด disconnect หรือ token หมดอายุ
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
