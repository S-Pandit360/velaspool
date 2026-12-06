# VelaSpool — Remote Printer Bridge for Windows

**VelaSpool** is a single, bidirectional Windows desktop application that works like remote desktop — built specifically for your printers. Install or run the same app on the PC connected to your USB/Wi-Fi printers (Host) and on any remote PC (Client), sign in with the **same Gmail account**, and print from anywhere.

---

## Key Features

1. **One Unified App (`VelaSpool-Setup.exe` & `VelaSpool.exe`)**
   - **Host Mode (Share My Printers):** Shares any USB, Wi-Fi, or Network printer connected to your PC over Direct LAN and a built-in Cloudflare Quick Tunnel (`cloudflared.exe`) or optional ngrok static domain.
   - **Client Mode (Remote Print):** Automatically discovers all online PCs signed into your Gmail account.
   - **Direct File Print:** Drag & drop `PDF`, `DOCX`, `DOC`, `XLSX`, `XLS`, `JPG`, `PNG`, `TXT` with live sheet preview, N-up (`2-in-1` to `16-in-1`), watermarks, duplex, and color controls.
   - **Print From Any Windows App (Word, Excel, Photoshop, Chrome, etc.):** Click **Install Virtual Printer** inside VelaSpool once to register **`VelaSpool Remote Printer`** in Windows Control Panel. Printing to it from any application pops up VelaSpool so you can pick the target remote PC and printer.

2. **100% Free Gmail Sync (No Firebase Account Needed for Users)**
   - Users simply click **Sign in with Gmail** using their regular Gmail account.
   - Powered by Firebase Auth + Firebase Realtime Database (REST) on the free Spark tier, keeping device metadata isolated per user (`velaspool_users/$uid`).
   - Print documents stream directly PC-to-PC (Direct LAN or HTTPS Tunnel) — **files never pass through or stay on Firebase**.

3. **Auto-Detection of Printer Specs**
   - Reads Windows printer drivers and `PrintCapabilitiesXML` automatically to detect **Company / Brand** (`Brother`, `HP`, `Canon`, `Epson`, `Samsung`, `Xerox`, `Ricoh`, etc.), **Model**, **Color vs B&W**, **Duplex (2-Sided) vs Single-Sided**, and **Connection Type**.
   - Print controls automatically lock Color on B&W-only printers and disable 2-sided printing on single-sided printers.

4. **Zero-Leftover Privacy & Clean Uninstall**
   - **Auto-Delete After Print:** Uploaded source files and temporary converted PDFs are automatically deleted from disk as soon as printing completes, cancels, or expires.
   - **Full Windows Uninstaller (`VelaSpool-Setup.exe`):** Uninstalling from *Windows Settings -> Apps* stops background processes, removes `VelaSpool Remote Printer`, deletes `C:\ProgramData\VelaSpool`, and wipes `%APPDATA%\VelaSpool`, `%LOCALAPPDATA%\VelaSpool`, and startup registry entries.
   - **In-App Wipe:** Click **Settings & Firebase -> Uninstall & Wipe All PC Data** to erase all local data (and optionally the portable `.exe`).

---

## Usage Guide (2 PCs)

1. **On your Printer PC (Host):**
   - Run `VelaSpool-Setup.exe` (recommended) or `VelaSpool.exe`.
   - Click **Sign in with Gmail** and log in with your Gmail account.
   - Ensure **Host Share** (top bar) is turned **ON**. Your connected printers appear under **My Printers (Host)**.
2. **On your Laptop / Remote PC (Client):**
   - Run VelaSpool and click **Sign in with Gmail** using the **exact same Gmail account**.
   - Go to **Remote Print**, select your Printer PC and printer, and drop a file — **or** click **Install Virtual Printer** once so you can print directly from Word, Excel, Photoshop, and Chrome via `VelaSpool Remote Printer`.

---

## Development & Building From Source

```powershell
# 1. Install dependencies
npm.cmd install

# 2. Run desktop app locally
npm.cmd run desktop

# 3. Build Windows Installer (VelaSpool-Setup.exe) & Portable (VelaSpool.exe)
npm.cmd run build:exe
```

Built installers are generated inside `dist/`:
- `dist/VelaSpool-Setup.exe` — Windows installer with full Add/Remove Programs uninstaller
- `dist/VelaSpool.exe` — Standalone portable executable

---

## Website & GitHub Releases Hosting

The static documentation & download site lives in `website/`:
1. Upload `dist/VelaSpool-Setup.exe` and `dist/VelaSpool.exe` to a **GitHub Release** on your repository.
2. Set your GitHub `owner` and `repo` inside `website/public/config.js`.
3. Deploy `website/` to Firebase Hosting (free Spark plan) by running `website/deploy-to-firebase.bat`.
"# velaspool" 
