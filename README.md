<p align="center">
  <a href="#install-in-chrome-or-brave"><picture>
    <source media="(max-width: 600px)" srcset="assets/banner-mobile.svg">
    <img src="assets/banner.svg" alt="Pulse for Chrome and Brave. The word Pulse is drawn as a heartbeat. At 100% of the Claude limit it goes flat, then beats again when the chat moves to ChatGPT, Gemini, Grok, DeepSeek or Qwen" width="100%">
  </picture></a>
</p>

# Pulse: Claude usage tracker for Chrome and Brave

Pulse is a free, open source browser extension that shows your Claude usage limits live on claude.ai: the 5-hour session, the weekly limit and when each one resets. When Claude says you're out of messages, it moves the chat to ChatGPT, Gemini, Grok, DeepSeek or Qwen so you can finish the work.

![A usage bar above the message box shows 64%, when it resets, and about 12 replies left](assets/screen-meter.png)

<sub>Every screenshot on this page is the real extension, running on a sample chat with sample numbers.</sub>

## Install in Chrome or Brave

You don't need to know any coding. It takes about two minutes and works on Windows, Mac and Linux. The pictures are from Chrome; Brave has the same buttons in the same places.

### Step 1. Download Pulse

<a href="https://github.com/pabitra-hota/pulse/releases/latest/download/pulse.zip"><img src="assets/download.svg" alt="Download pulse.zip" height="52"></a>

Older versions and release notes are on the [Releases page](https://github.com/pabitra-hota/pulse/releases).

### Step 2. Unzip it

- Windows: right-click `pulse.zip`, choose Extract All, then Extract.
- Mac: double-click `pulse.zip`. Safari may have unzipped it for you already.

You now have a folder called `pulse`. Move it somewhere safe, such as Documents. The browser runs Pulse from this folder, so don't delete it later.

### Step 3. Turn on Developer mode

Copy the line for your browser, paste it in the address bar and press Enter.

Chrome:

```
chrome://extensions
```

Brave:

```
brave://extensions
```

Then turn on the Developer mode switch in the top right corner.

![The Extensions page with the Developer mode switch marked in the top right corner](assets/step-3-developer-mode.png)

### Step 4. Click Load unpacked

Three new buttons appear. Click Load unpacked, then choose the `pulse` folder from step 2.

![The Load unpacked button marked at the top left of the Extensions page](assets/step-4-load-unpacked.png)

### Step 5. Check that it's there

Pulse shows up as a card with its switch turned on. A welcome page also opens.

![The Pulse card on the Extensions page, switched on](assets/step-5-installed.png)

### Step 6. Pin it

If you don't see the Pulse icon next to the address bar, click the puzzle piece, then the three dots beside Pulse, then Pin to toolbar. Some versions show a small pin beside the name; click that.

![The puzzle piece menu open, with the three dots and Pin to toolbar marked](assets/step-6-pin.png)

### Step 7. Open Claude

Go to [claude.ai](https://claude.ai) and sign in as usual. If the page was already open, reload it. The usage bar sits right above the message box.

### If something goes wrong

| What you see | What to do |
|---|---|
| "Manifest file is missing or unreadable" | You picked the wrong folder. Choose the one that has `manifest.json` directly inside it |
| No bar on claude.ai | Reload the page and check that you're signed in |
| Pulse disappeared | The `pulse` folder was moved or deleted. Load it again from step 4 |
| You want the newest version | Download the zip again, replace the files in your `pulse` folder, then click the round arrow on the Pulse card |

## What it does

### Moves your chat when Claude runs out

![A card says you're out of Claude messages until 2:51 PM and offers ChatGPT, Gemini, Grok, DeepSeek and Qwen](assets/screen-limit.png)

Pick an AI and Pulse opens it with a summary of your chat already in the message box. The full chat is attached as a file when anything was shortened. You read it and press send; Pulse never sends for you. It works between all six: Claude, ChatGPT, Gemini, Grok, DeepSeek and Qwen.

### Shows where your limit is going

<p>
  <img src="assets/screen-now.png" alt="The Now tab: 64% of the session used, a chart of the pace, and about 12 replies left" width="49%">
  <img src="assets/screen-trends.png" alt="The Trends tab: a usage chart, peak session, and a grid of the hours you use Claude most" width="49%">
</p>

### And the rest

| Feature | What you get |
|---|---|
| Forecast | The time you'll hit 100% at your current speed, and roughly how many replies are left |
| Cost of each reply | How much each reply, chat and model takes from your 5-hour session |
| Export | The open chat saved as a Markdown file |
| Auto-correct | Fixes typos while you type a prompt, offline. Press Backspace right after a fix to undo it |
| Claude skills for you | New Claude skills and plugins that match what you chat about |
| Notifications | A warning at 75% and 90%, and a ping when a busy limit resets |

Auto-correct, skills and notifications each have a switch in Settings.

| Shortcut | Action |
|---|---|
| `Alt+Shift+U` | Open Pulse |
| `Alt+Shift+O` | Show or hide the bar |
| `Alt+Shift+E` | Export the chat |
| `Alt+Shift+F` | Continue in another AI |

On a Mac, Alt is the Option key.

## Common questions

### How do I check how much Claude usage I have left?

Claude shows it under Settings, Usage. Pulse puts the same numbers above the message box, updates them after every reply, and estimates how many replies are left.

### When does my Claude limit reset?

The 5-hour session and the weekly limit reset at different times. Pulse shows the date, the time and a countdown for both.

### Can I continue a Claude chat in ChatGPT or Gemini?

Yes. Click Fork and pick an AI. Pulse writes a summary of the chat into the new message box, and you press send. It works in the other direction too, from ChatGPT, Gemini, Grok, DeepSeek or Qwen back to Claude.

### Does Pulse give me more Claude messages?

No. It can't raise or bypass any limit. It shows the limit early and helps you carry on somewhere else.

## Privacy

Your usage, chats and settings stay in your browser. There is no Pulse server, no account and no tracking. What you type for auto-correct never leaves your computer.

Pulse reads your usage from claude.ai with your own login. It also downloads public skill lists from GitHub. Your chats are never part of those requests. A chat goes to another AI only when you choose one and press send there.

## For developers

Plain JavaScript, Manifest V3, no build step.

```
background/    service worker: usage, history, badge, notifications
content/       what runs on claude.ai and the other AI sites
lib/           parsing, forecasts, chat transfer, spelling
popup/         Now, Trends, Chats and Settings
onboarding/    welcome page
tests/         unit tests and a full browser test
tools/         dictionary builder, spelling trainer, pack.sh
```

```bash
node --test tests/*.test.js
node tests/e2e.js
sh tools/pack.sh
```

`e2e.js` needs Brave or Chromium. `pack.sh` rebuilds `download/pulse.zip`; run it after you change the code, then attach the new zip to a release. Keep the name `pulse.zip` so the download button finds it.

Found a bug? [Open an issue](https://github.com/pabitra-hota/pulse/issues) and paste the report from Settings, Diagnostics, Copy. It has no chat content in it.

## License and credit

Pulse is open source under the [Apache License 2.0](LICENSE). You can use it, change it and share it, including in paid products. If you share it or anything built from its code, you must keep the copyright lines and the credit in [NOTICE](NOTICE). This line is enough for your README or About page:

```
Based on Pulse by Pabitra Ranjan Hota (https://github.com/pabitra-hota/pulse)
```

The dictionary in `lib/dict` is built from [SCOWL](http://wordlist.aspell.net/) by Kevin Atkinson, [wordfreq](https://github.com/rspeer/wordfreq) and Wikipedia's [lists of common misspellings](https://en.wikipedia.org/wiki/Wikipedia:Lists_of_common_misspellings/For_machines), and is shared under CC BY-SA 4.0.

Pulse is an independent project. It isn't made or endorsed by Anthropic or the other AI companies named here.

Made by [Pabitra Ranjan Hota](https://github.com/pabitra-hota).
