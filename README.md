# VelaSpool — Cross-Platform Remote Printer Bridge (Windows, macOS & Linux)

**VelaSpool** is a single, bidirectional desktop application for **Windows, macOS, and Linux** that works like remote desktop — built specifically for your printers. Run VelaSpool on the computer connected to your USB/Wi-Fi printers (Host) and on any other Windows, Mac, or Linux machine (Client), sign in with the **same Gmail account**, and print from anywhere.

---

## Key Features

1. **Cross-Platform & Bidirectional (`Windows` + `macOS` + `Linux`)**
   - **Host Mode (Share My Printers):** Shares any USB, Wi-Fi, or Network printer connected to your Windows (Print Spooler) or macOS/Linux (CUPS) machine over Direct LAN and a built-in Cloudflare Quick Tunnel (`cloudflared`) or optional ngrok static domain.
   - **Client Mode (Remote Print):** Automatically discovers all online devices signed into your Gmail account across any OS combination (e.g., MacBook -> Windows printer, Linux -> Mac printer).
   - **Direct File Print:** Drag & drop `PDF`, `DOCX`, `DOC`, `XLSX`, `XLS`, `JPG`, `PNG`, `TXT` with live sheet preview, N-up (`2-in-1` to `16-in-1`), watermarks, duplex, and color controls.
   - **Print From Any App:**
     - **Windows:** Registers `VelaSpool Remote Printer` in Control Panel (Word, Excel, Photoshop, Chrome, etc.).
     - **macOS:** Installs `Print via VelaSpool` inside the system **Print -> PDF** menu (zero root password required).
     - **Linux:** Registers `VelaSpool-Remote-Printer` via a native CUPS backend (`lpadmin`).

2. **100% Free Gmail Sync & Built-In Auto-Updater**
   - Users simply click **Sign in with Gmail** using their regular Gmail account.
   - Print documents stream directly PC-to-PC (Direct LAN or HTTPS Tunnel) — **files never pass through or stay on Firebase**.
   - Checks `S-Pandit360/velaspool` GitHub Releases automatically and supports 1-click in-app updates for Windows (`.exe`), macOS (`.zip`/`.dmg`), and Linux (`.AppImage`/`.deb`).

3. **Auto-Detection of Printer Specs**
   - Inspects Windows drivers / `PrintCapabilitiesXML` and macOS/Linux CUPS PPDs (`lpstat` / `lpoptions`) to detect **Company / Brand** (`Brother`, `HP`, `Canon`, `Epson`, `Samsung`, `Xerox`, `Ricoh`, etc.), **Model**, **Color vs B&W**, **Duplex (2-Sided) vs Single-Sided**, and **Connection Type**.

4. **Zero-Leftover Privacy & Clean Uninstall**
   - **Auto-Delete After Print:** Uploaded source files and temporary converted PDFs are deleted from disk automatically as soon as printing completes, cancels, or expires.
   - **Complete Uninstall:** Windows Setup includes a clean Add/Remove Programs uninstaller; all platforms include **Settings -> Uninstall & Wipe All PC Data**.

---

## Building From Source & Cloud CI Releases

```powershell
# Install dependencies
npm install

# Run desktop app locally
npm run desktop

# Build for your OS
npm run build:win     # Windows (VelaSpool-Setup.exe & VelaSpool.exe)
npm run build:mac     # macOS (DMG & ZIP for arm64 + x64 — run on macOS)
npm run build:linux   # Linux (AppImage & deb — run on Linux)
```

### Multi-OS GitHub Actions Auto-Release
`.github/workflows/release.yml` automatically builds **Windows + macOS (Apple Silicon & Intel) + Linux (`.AppImage` & `.deb`)** in parallel on GitHub's cloud runners whenever you push a version tag:

```powershell
git tag v1.1.0
git push origin v1.1.0
```
