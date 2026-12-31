# Nearhand

*[Leia em português](README.pt-BR.md)*

Simple remote access for Windows. See the screen of another PC and use its mouse and keyboard, with no login, no account and no server of your own. The two PCs talk directly to each other.

![A remote session](docs/session.png)

## Features

### Remote control
- **Screen, mouse and keyboard**, with monitor switching, full screen and a quality that adapts to the network and to a slow PC.
- **Alt+Tab, Win and Print Screen go to the other PC** while its screen is in use. The *Keys* menu has them too.
- **Files** in both directions, and **copied text and images** shared between the PCs, screenshots included (it can be turned off). Drag files onto the remote screen and they land in the folder or desktop you drop them on.
- **Fast clicks and keys**: each one travels by two paths, so a lost packet does not hold it back.
- **Reconnects by itself** when the connection drops.

### Security
- **New PCs need approval**: a one-time password appears on the PC being accessed. Nothing is shown before that.
- **Phone code** (optional): every connection asks for 6 digits from an authenticator app, such as Google Authenticator, with backup codes in case you lose the phone.
- **Always visible**: a side panel shows who is connected and since when. It collapses to a small red tab, but never disappears.
- **Access history**, including attempts that were turned away.
- **Ends forgotten sessions** after a time without use.

| Approving a new PC | Being controlled |
| --- | --- |
| ![One-time password](docs/approve.png) | ![Side panel](docs/panel.png) |

### App
- Saved computers: type the code once, then it is one click.
- English, Portuguese, Spanish, Chinese and Russian, following Windows or your choice.
- Dark by default, with a light mode.
- Minimizes to the tray, and can start with Windows.

| Your computers | Phone code |
| --- | --- |
| ![Home](docs/home.png) | ![Phone code setup](docs/phone-code.png) |

## Install

Download from the latest release:

- `Nearhand-Setup-<version>.exe`: installer. Choose the language and the folder. Best for the PC you want to reach.
- `Nearhand-Portable-<version>.exe`: runs without installing. Best for the PC you connect from.

The files are not code-signed, so Windows may show an "unknown app" warning.

Then, on the PC you want to reach, copy the 12-character access code. On the other PC, type it under *Access another computer*.

## How it works

1. Both PCs derive a secret address and a key from the access code (PBKDF2, 600,000 rounds). The code itself is never sent.
2. They exchange encrypted messages (AES-256-GCM) at that address through public Nostr relays. A relay sees IP addresses, times and random bytes, not the code or the content.
3. A direct WebRTC connection opens between the PCs, encrypted end to end. Screen, input and files go through it, not through the relays.
4. The PC being accessed checks the other one's own key (Ed25519), tied to that connection, and asks for the one-time password or the phone code when needed.

Codes and keys are stored encrypted by Windows. The history and the performance log stay on the PC, have a size limit, and never contain the screen, keys, anything copied, passwords or codes.

## Limits

- Networks that block direct connections need a TURN server, set under *Settings > Network*.
- The Windows lock screen, administrator (UAC) prompts, password prompts and programs opened as administrator cannot be controlled. A notice explains it while it lasts. Keep the remote PC on and unlocked.
- Anyone using an approved PC can connect with one click unless the phone code is on. Lock that PC when you leave.
- The code has not been reviewed by a security specialist.
- Windows x64 only.

## Build

Requires Node.js 24 or similar.

```powershell
npm install
node node_modules/electron/install.js
npm start
npm test
npm run dist
```

`npm test` opens isolated copies off-screen and connects them for real. Mouse, keyboard and clipboard are simulated, so your PC is not disturbed. `npm run shots` takes the images on this page. Installers are written to `out/`.

| Path | What's there |
| --- | --- |
| `src/main.js` | Windows, tray, saved data and everything the pages may ask for |
| `src/host.js`, `src/viewer.js` | The PC being accessed, and the PC that accesses |
| `src/signal.js` | How the two PCs find each other |
| `src/trust.js` | Who may enter: device keys, one-time password, phone code |
| `src/order.js` | Clicks and keys by two paths, applied once and in order |
| `src/input-process.js`, `src/input.js` | Mouse and keyboard through `SendInput`, in their own process |
| `src/hotkeys.js` | Holds Alt+Tab and similar keys, only while the other PC's screen is in use |
| `src/clipboard.js`, `src/clips.js` | Copied text and images |
| `src/i18n.js` | All the text, in five languages |

## Adapting it

- **Another language**: add a column in `src/i18n.js` and the matching entry in `installerLanguages`. `node test/i18n.js` lists anything missing.
- **Your own relays or STUN servers**: the lists are at the top of `src/main.js`.
- Keep the **approval checks in the main process**: `hosting` refuses any session that `trust.js` did not authorize.
- Keep **input in its own process**. When someone clicks a title bar, Windows holds the app's main process until the button is released, and the release would never arrive.
- Keep the **side panel visible**. Whoever is at the PC should always know that someone is connected.

## License

[MIT](LICENSE) © AjKaBaL

## Credits

A personal project by [AjKaBaL](https://github.com/AjKaBaL).
