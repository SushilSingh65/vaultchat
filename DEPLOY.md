# 🔒 VaultChat — Deployment Guide
# Free Deployment on Render.com (Recommended)
# ================================================

## WHAT'S IN THIS ZIP
```
vaultchat/
├── server/
│   └── index.js          ← Node.js backend (Express + Socket.IO + SQLite)
├── client/
│   └── public/
│       ├── index.html    ← Full UI
│       ├── style.css     ← Styling
│       ├── crypto.js     ← AES-256-GCM + ECDH encryption engine
│       └── app.js        ← Frontend logic
├── package.json
├── .env.example
├── .gitignore
└── DEPLOY.md             ← This file
```

---

## HOW THE SECURITY WORKS
- **Registered chat**: Messages encrypted with AES-256-GCM. Key derived via PBKDF2 (100,000 rounds) from your token + contact pair. Server stores only ciphertext.
- **Anonymous room**: ECDH P-256 key exchange happens directly between browsers via WebSocket relay. Server only sees encrypted blobs — it literally cannot decrypt them.
- **ISP**: Sees only TLS-encrypted WebSocket frames. Cannot determine message content, size of plaintext, or who you're talking to beyond the server hostname.
- **Passwords**: Hashed with bcrypt (cost factor 12) — never stored in plaintext.
- **Self-destruct**: Timer runs both client and server side. Expired messages are overwritten with `[deleted]` in the database.

---

## OPTION 1 — Deploy FREE on Render.com (Easiest)

### Step 1: Create a GitHub Repository
1. Go to https://github.com and sign up/login
2. Click **"New repository"** → name it `vaultchat` → click **Create**
3. Upload all files from this ZIP:
   - Click **"uploading an existing file"**
   - Drag ALL files/folders from the ZIP → click **Commit changes**

### Step 2: Deploy on Render
1. Go to https://render.com and sign up (free)
2. Click **"New +"** → **"Web Service"**
3. Connect your GitHub account → select your `vaultchat` repo
4. Fill in these settings:
   ```
   Name:           vaultchat (or anything you like)
   Environment:    Node
   Build Command:  npm install
   Start Command:  npm start
   Plan:           Free
   ```
5. Click **"Advanced"** → **"Add Environment Variable"**:
   ```
   Key:   JWT_SECRET
   Value: (paste a long random string, e.g. from https://generate-secret.vercel.app/64)
   ```
6. Click **"Create Web Service"**
7. Wait ~2 minutes for deploy → your app is live at `https://vaultchat-xxxx.onrender.com`

⚠️ **Free tier note**: Render free services sleep after 15 minutes of inactivity and take ~30 seconds to wake up. Upgrade to Starter ($7/mo) for always-on.

---

## OPTION 2 — Deploy FREE on Railway.app

### Step 1: Push to GitHub (same as above)

### Step 2: Deploy on Railway
1. Go to https://railway.app → sign up with GitHub
2. Click **"New Project"** → **"Deploy from GitHub repo"** → select `vaultchat`
3. Railway auto-detects Node.js — click **Deploy**
4. Go to **Variables** tab → add:
   ```
   JWT_SECRET = (your random secret)
   ```
5. Go to **Settings** → **Networking** → **Generate Domain**
6. Your app is live! Free tier gives $5 of credit/month (~500 hours)

---

## OPTION 3 — Run Locally on Your Computer

### Requirements
- Node.js 18+ → download from https://nodejs.org

### Steps
```bash
# 1. Unzip the project
unzip vaultchat.zip
cd vaultchat

# 2. Install dependencies
npm install

# 3. Create environment file
cp .env.example .env
# Edit .env and set JWT_SECRET to any long random string

# 4. Start the server
npm start

# 5. Open in browser
# Go to: http://localhost:3000
```

---

## OPTION 4 — Deploy on VPS (DigitalOcean, Hetzner, etc.)

```bash
# On your server:
git clone https://github.com/YOURUSERNAME/vaultchat.git
cd vaultchat
npm install

# Set environment variable
export JWT_SECRET="your-super-long-random-secret"

# Run with PM2 (keeps it alive)
npm install -g pm2
pm2 start server/index.js --name vaultchat
pm2 startup && pm2 save

# Optional: Nginx reverse proxy for port 80/443
# Install: sudo apt install nginx certbot python3-certbot-nginx
```

---

## HOW TO USE THE APP

### Registered Mode (accounts with contacts)
1. Open the app URL
2. Click **Register** → enter name + password → your **5-digit ID** is shown — **save it!**
3. Share your ID with friends
4. Click **Login** → enter your ID + password
5. Click **＋** to add a contact by their ID
6. Click a contact → type and send encrypted messages
7. Use **⏱ Self-destruct** timer to auto-delete messages after 30s / 1m / 5m / 1h / 1d

### Anonymous Room Mode (no account needed)
1. Click the **🔥** button in the top bar
2. **Host**: Enter your name → click "Create New Room" → share the 8-character code
3. **Guest**: Enter your name → paste the code → click "Join Room"
4. Encryption is established automatically via ECDH key exchange
5. Chat, share images and videos securely
6. **When either person leaves → room is destroyed, code expires, all messages gone**

### Sharing Images & Videos
- Click the 📎 button while in any chat
- Select an image (up to 10MB) or video (up to 50MB)
- File is encrypted client-side before sending

---

## SECURITY SUMMARY FOR TECH-SAVVY USERS
| Threat | Protection |
|--------|-----------|
| Server reading messages | AES-256-GCM encryption — server stores ciphertext only |
| ISP traffic analysis | All comms over TLS (HTTPS/WSS) |
| Anonymous room interception | ECDH P-256 — shared key never sent to server |
| Password theft | bcrypt cost-12 hashing; JWT tokens expire in 7 days |
| Room code reuse | Code destroyed on disconnect; new random code each time |
| Brute force login | Rate limited: 20 attempts per 15 minutes |
| Large payload attacks | Request size limited to 25MB |

---

## CUSTOMIZATION
- Change app name: Edit "VaultChat" in `client/public/index.html`
- Change colors: Edit CSS variables in `client/public/style.css`
- Change token expiry: Edit `expiresIn: '7d'` in `server/index.js`
- Change rate limits: Edit `rateLimit()` calls in `server/index.js`
- Persistent DB path: Set `DB_PATH` env variable to a mounted volume path

---

Made with 🔒 — No ads, no tracking, no telemetry.
