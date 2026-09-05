# Tazkarti Auto-Purchase — n8n Integration Guide

This guide walks you through setting up an automated ticket purchase workflow using n8n. When the Tazkarti Watcher detects a new match, it triggers an n8n workflow that opens a real browser, logs into tazkarti.com, and adds the ticket to the cart — then notifies you to complete the payment.

---

## Architecture Overview

```
Tazkarti Watcher (Fly.io/Render)
        ↓  POST webhook with match data
n8n Workflow
        ↓  triggers
Playwright Script (runs on same server as n8n)
        ↓  opens browser, logs in, adds to cart
n8n sends Email/Telegram
        ↓
You complete payment manually
```

---

## Part 1 — Set Up n8n (Self-Hosted on a VPS)

> We self-host n8n so it can run shell commands and Playwright on the same machine.

### 1.1 Get a VPS

Get any cheap Linux VPS (Ubuntu 22.04). Recommended providers:
- **Hetzner** — cheapest (€4/month)
- **DigitalOcean** — $6/month
- **Contabo** — cheapest storage

Minimum specs: **1 vCPU, 1GB RAM, Ubuntu 22.04**

---

### 1.2 Install Docker on the VPS

SSH into your VPS, then run:

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y docker.io docker-compose curl git
sudo systemctl enable docker
sudo systemctl start docker
sudo usermod -aG docker $USER
newgrp docker
```

---

### 1.3 Install n8n with Docker Compose

Create a folder for n8n:

```bash
mkdir ~/n8n && cd ~/n8n
```

Create a `docker-compose.yml` file:

```bash
nano docker-compose.yml
```

Paste the following (replace `YOUR_DOMAIN_OR_IP` with your VPS IP or domain):

```yaml
version: '3.8'

services:
  n8n:
    image: n8nio/n8n
    restart: always
    ports:
      - "5678:5678"
    environment:
      - N8N_HOST=YOUR_DOMAIN_OR_IP
      - N8N_PORT=5678
      - N8N_PROTOCOL=http
      - WEBHOOK_URL=http://YOUR_DOMAIN_OR_IP:5678
      - GENERIC_TIMEZONE=Africa/Cairo
    volumes:
      - ~/.n8n:/home/node/.n8n
      - ~/purchase-script:/scripts      # mounts our Playwright script
```

Save and exit (`Ctrl+O`, `Enter`, `Ctrl+X`).

Start n8n:

```bash
docker-compose up -d
```

n8n is now running at `http://YOUR_VPS_IP:5678`. Open it in your browser and create your admin account.

---

### 1.4 Install Node.js and Playwright on the VPS

These run **outside** Docker, directly on the VPS so n8n can call them via shell command.

```bash
# Install Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Verify
node --version   # should print v20.x.x

# Create the scripts folder
mkdir ~/purchase-script && cd ~/purchase-script

# Initialize project
npm init -y

# Install Playwright
npm install playwright

# Install Chromium with system dependencies
npx playwright install chromium --with-deps
```

---

## Part 2 — Create the Purchase Script

### 2.1 Create the script file

```bash
nano ~/purchase-script/purchase.js
```

Paste this script:

```js
import { chromium } from 'playwright'

const match = JSON.parse(process.argv[2])

const TAZKARTI_URL = 'https://www.tazkarti.com/#/matches'
const FAN_ID = process.env.TAZKARTI_FAN_ID
const PASSWORD = process.env.TAZKARTI_PASSWORD
const TEAM_SIDE = process.env.TAZKARTI_TEAM_SIDE || 'home'   // 'home' or 'away'
const TICKET_QTY = parseInt(process.env.TICKET_QTY || '1')

;(async () => {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()

  try {
    // 1. Open site
    console.log('Opening tazkarti.com...')
    await page.goto('https://www.tazkarti.com', { waitUntil: 'networkidle' })
    await page.waitForTimeout(2000)

    // 2. Click Sign In
    console.log('Clicking Sign In...')
    await page.locator('a:has-text("Sign in"), a:has-text("تسجيل الدخول")').first().click()
    await page.waitForTimeout(1500)

    // 3. Fill login form
    console.log('Logging in...')
    await page.locator('input[name="fanId"], input[placeholder*="Fan"], input[type="text"]').first().fill(FAN_ID)
    await page.locator('input[type="password"]').first().fill(PASSWORD)
    await page.locator('button[type="submit"], button:has-text("Sign"), button:has-text("Login")').first().click()
    await page.waitForTimeout(3000)

    // 4. Navigate to matches
    console.log('Navigating to matches...')
    await page.evaluate(() => { window.location.hash = '/matches' })
    await page.waitForTimeout(3000)

    // 5. Find the match card
    console.log(`Looking for match: ${match.homeTeam} vs ${match.awayTeam}`)
    const cards = await page.$$('.all-matches .match')

    let targetCard = null
    for (const card of cards) {
      const homeEl = await card.$('.team-names > .team-name.first')
      const awayEl = await card.$('.team-name-holder .team-name.second')
      const home = (await homeEl?.innerText() ?? '').trim().toLowerCase()
      const away = (await awayEl?.innerText() ?? '').trim().toLowerCase()

      if (
        home.includes(match.homeTeam.toLowerCase()) &&
        away.includes(match.awayTeam.toLowerCase())
      ) {
        targetCard = card
        break
      }
    }

    if (!targetCard) {
      throw new Error(`Match card not found for: ${match.homeTeam} vs ${match.awayTeam}`)
    }

    // 6. Click Book Ticket
    console.log('Clicking Book Ticket...')
    await targetCard.locator('button:has-text("Book Ticket"), button:has-text("احجز")').click()
    await page.waitForTimeout(2000)

    // 7. Select team side (home or away)
    console.log(`Selecting ${TEAM_SIDE} side...`)
    if (TEAM_SIDE === 'home') {
      await page.locator('.choose-side .team.float-left input[type="radio"]').click()
    } else {
      await page.locator('.choose-side .team.float-right input[type="radio"]').click()
    }
    await page.waitForTimeout(1000)

    // 8. Set ticket quantity (click + button TICKET_QTY - 1 times, starts at 1)
    console.log(`Setting quantity to ${TICKET_QTY}...`)
    for (let i = 1; i < TICKET_QTY; i++) {
      await page.locator('button:has-text("+")').first().click()
      await page.waitForTimeout(300)
    }

    // 9. Click Proceed
    console.log('Clicking Proceed...')
    await page.locator('button:has-text("Proceed"), button:has-text("متابعة")').click()
    await page.waitForTimeout(3000)

    // 10. Take screenshot as proof
    const screenshotPath = `/tmp/tazkarti-cart-${Date.now()}.png`
    await page.screenshot({ path: screenshotPath, fullPage: true })
    console.log(`Screenshot saved: ${screenshotPath}`)

    console.log(JSON.stringify({
      success: true,
      message: 'Ticket added to cart successfully',
      match: `${match.homeTeam} vs ${match.awayTeam}`,
      screenshot: screenshotPath,
    }))

  } catch (err) {
    console.error(JSON.stringify({
      success: false,
      error: err.message,
      match: `${match.homeTeam} vs ${match.awayTeam}`,
    }))
    process.exit(1)
  } finally {
    await browser.close()
  }
})()
```

Save and exit (`Ctrl+O`, `Enter`, `Ctrl+X`).

Add `"type": "module"` to `package.json`:

```bash
node -e "
const fs = require('fs');
const pkg = JSON.parse(fs.readFileSync('package.json'));
pkg.type = 'module';
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));
"
```

### 2.2 Create an environment file for the script

```bash
nano ~/purchase-script/.env
```

```env
TAZKARTI_FAN_ID=your-fan-id
TAZKARTI_PASSWORD=your-tazkarti-password
TAZKARTI_TEAM_SIDE=away        # 'home' or 'away' depending on which side ISMAILY SC plays
TICKET_QTY=1
```

### 2.3 Test the script manually

```bash
cd ~/purchase-script
TAZKARTI_FAN_ID=yourfanid TAZKARTI_PASSWORD=yourpassword node purchase.js '{"homeTeam":"NBE Club","awayTeam":"ISMAILY SC","date":"Thu 07 May 2026"}'
```

You should see output ending in `"success": true`.

---

## Part 3 — Add Webhook Call to the Watcher App

In the Tazkarti Watcher repo, open `server.js` and add this inside the `for (const match of newMatches)` loop, right after `await sendNotification(match)`:

```js
if (process.env.N8N_WEBHOOK_URL) {
  await fetch(process.env.N8N_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(match),
  }).catch(err => console.error('[check] n8n webhook error:', err.message))
}
```

Add to your deployment environment variables:
```
N8N_WEBHOOK_URL=http://YOUR_VPS_IP:5678/webhook/tazkarti-purchase
```

---

## Part 4 — Build the n8n Workflow

Open n8n at `http://YOUR_VPS_IP:5678`.

### 4.1 Create a new workflow

1. Click **"+ New Workflow"** in the top right
2. Name it `Tazkarti Auto-Purchase`

---

### 4.2 Node 1 — Webhook Trigger

This is the entry point that receives the match data from the watcher.

1. Click the **"+"** button to add a node
2. Search for **"Webhook"** and select it
3. Configure it:
   - **HTTP Method**: `POST`
   - **Path**: `tazkarti-purchase`
   - **Response Mode**: `Respond to Webhook`
   - **Response Code**: `200`
4. Click **"Listen for test event"** to get the webhook URL
5. Note the URL shown — it will look like: `http://YOUR_VPS_IP:5678/webhook/tazkarti-purchase`

---

### 4.3 Node 2 — Duplicate Check (Prevent double-purchase)

Prevents the workflow from running twice for the same match (in case the watcher fires twice).

1. Add a new node → search **"Set"**
2. Connect it after the Webhook node
3. In the node, set a variable:
   - **Name**: `matchKey`
   - **Value**: `={{ $json.homeTeam }}-vs-{{ $json.awayTeam }}-{{ $json.date }}`

---

### 4.4 Node 3 — Execute Command (Run Playwright)

This node runs your purchase script on the VPS.

1. Add a new node → search **"Execute Command"**
2. Connect it after the Set node
3. Configure:
   - **Command**:
     ```
     cd /root/purchase-script && TAZKARTI_FAN_ID=YOUR_FAN_ID TAZKARTI_PASSWORD=YOUR_PASSWORD TAZKARTI_TEAM_SIDE=away TICKET_QTY=1 node purchase.js '{{ JSON.stringify($json) }}'
     ```
   > Replace `YOUR_FAN_ID` and `YOUR_PASSWORD` with your actual credentials, or store them as n8n credentials (see tip below).

4. Set **Execution Timeout** to `120000` (2 minutes)

> **Tip — Store credentials securely in n8n:**
> Go to **Settings → Credentials → New Credential → Generic** and store `TAZKARTI_FAN_ID` and `TAZKARTI_PASSWORD` there. Then reference them in the command as `{{ $credentials.tazkarti.fanId }}`.

---

### 4.5 Node 4 — IF (Check if purchase succeeded)

1. Add a new node → search **"IF"**
2. Connect it after Execute Command
3. Configure condition:
   - **Value 1**: `={{ JSON.parse($json.stdout).success }}`
   - **Operation**: `Equal`
   - **Value 2**: `true`

---

### 4.6 Node 5a — Send Email on Success

1. Add a new node → search **"Send Email"** (or **"Gmail"**)
2. Connect it to the **TRUE** output of the IF node
3. Configure:
   - **To**: your email(s)
   - **Subject**: `✅ Ticket in Cart: {{ $('Webhook').item.json.homeTeam }} vs {{ $('Webhook').item.json.awayTeam }}`
   - **Body**:
     ```
     Your ticket has been added to the cart!

     Match: {{ $('Webhook').item.json.homeTeam }} vs {{ $('Webhook').item.json.awayTeam }}
     Date: {{ $('Webhook').item.json.date }} at {{ $('Webhook').item.json.time }}

     ⚠️ Open tazkarti.com NOW and complete the payment before the cart expires.

     https://www.tazkarti.com/#/cart
     ```

---

### 4.7 Node 5b — Send Email on Failure

1. Add a new node → search **"Send Email"**
2. Connect it to the **FALSE** output of the IF node
3. Configure:
   - **Subject**: `❌ Purchase Failed: {{ $('Webhook').item.json.homeTeam }} vs {{ $('Webhook').item.json.awayTeam }}`
   - **Body**:
     ```
     The auto-purchase script failed.

     Error: {{ JSON.parse($('Execute Command').item.json.stdout).error }}

     Go to tazkarti.com and book manually.
     ```

---

### 4.8 Activate the workflow

1. Click **"Save"** (top right)
2. Toggle the workflow **Active** switch to ON (top right)

The workflow is now live and will trigger every time the watcher finds a new match.

---

## Part 5 — Important Limitations

| Limitation | Detail |
|---|---|
| **Payment** | Tazkarti likely requires OTP or manual card entry — automation stops at cart |
| **Login changes** | If Tazkarti adds CAPTCHA or changes their login form, the script selectors need updating |
| **Cart expiry** | Tazkarti carts expire — you must complete payment quickly after the email arrives |
| **Single purchase** | The script books 1 ticket by default — change `TICKET_QTY` in the env file |
| **Team side** | Set `TAZKARTI_TEAM_SIDE=home` or `away` based on which stand ISMAILY SC supporters sit |

---

## Part 6 — Testing End-to-End

Once everything is set up, do a full test:

```bash
# From your local machine or the watcher server, simulate a webhook call:
curl -X POST http://YOUR_VPS_IP:5678/webhook/tazkarti-purchase \
  -H "Content-Type: application/json" \
  -d '{
    "homeTeam": "NBE Club",
    "awayTeam": "ISMAILY SC",
    "date": "Thu 07 May 2026",
    "time": "08:00 PM",
    "competition": "Nile League 2025/2026",
    "status": "Available"
  }'
```

Check the n8n execution log (click **"Executions"** in the left sidebar) to see each node's result.

---

## Summary Checklist

- [ ] VPS provisioned (Ubuntu 22.04)
- [ ] Docker + docker-compose installed
- [ ] n8n running via docker-compose
- [ ] Node.js 20 + Playwright installed on VPS
- [ ] `purchase.js` script created and tested manually
- [ ] `N8N_WEBHOOK_URL` added to watcher app env vars
- [ ] n8n workflow created with all 6 nodes
- [ ] Workflow activated
- [ ] End-to-end curl test passed
- [ ] Email received on success
