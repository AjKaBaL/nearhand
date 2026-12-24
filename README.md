# Nearhand

Simple remote access for Windows. No login, no account, no server of your own.

Each PC has a 12-character access code. Type it once on the other PC and the computer is saved. The first time, the PC being accessed also shows a one-time password that must be typed on the new PC. After that it is one click. The interface is in Brazilian Portuguese.

## Features

- Screen viewing with mouse and keyboard control
- New PCs need approval with a one-time password; approved PCs can be removed at any time
- Saved computers, with codes encrypted by Windows
- Text clipboard and file transfer in both directions
- Monitor switching and full screen
- Automatic reconnection
- Dark by default, with a light mode option
- A side panel on the PC being accessed, showing who is connected, with a button to end the session. It collapses to a small tab but never disappears
- Minimizes to the tray

## Use

Download from Releases:

- `Nearhand-Setup-<version>.exe`: installs for the current user. Best for the PC you want to reach.
- `Nearhand-Portable-<version>.exe`: runs without installing. Best for the PC you connect from.

The files are not code-signed, so Windows may show an "unknown app" warning.

The access code works like a password. On its own it is not enough: a PC that was never approved also needs the one-time password, valid for 2 minutes and 3 tries. Nothing is shown before approval. Anyone using an already approved PC can connect with one click, so lock it when you leave. "Trocar código" replaces it and cuts off everyone who had the old one.

## How it works

The two PCs find each other through public Nostr relays. Messages are encrypted with a key derived from the access code (PBKDF2, AES-256-GCM), so relays only see random bytes. Screen, input and files then travel directly between the PCs over WebRTC, which is encrypted end to end.

## Limits

- Networks that block direct connections need a TURN server, set in "Ajustes de rede".
- The Windows lock screen and administrator (UAC) prompts cannot be controlled. Keep the remote PC on and unlocked.
- Windows x64 only.

## Build

Requires Node.js 24 or similar.

```
npm install
node node_modules/electron/install.js
npm start
npm test
npm run dist
```

`npm test` runs two isolated copies off-screen and connects them. It simulates mouse, keyboard and clipboard, so your PC is not disturbed. Installers are written to `out/`.

## Credits

A personal project by AjKaBaL, shared to help anyone with a similar idea.
