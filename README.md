# AI Agent Office

A software-only "office" of **27 AI agents and a general manager**, rendered as an isometric 3D office you can watch and talk to. You give the office a task in plain language; the general manager decides who should do it, the agents walk to the manager's desk to pick up the job, return to their own desks, and work on it. Each agent is a real [Google Antigravity](https://antigravity.google) (`agy acp`) session with its own role description (`GEMINI.md`), model and tool permissions.

It runs entirely on your own computer: a zero-dependency Node.js server plus a browser panel. There is no cloud service and nothing to install except Node.js and Google Antigravity CLI (`agy`).

<p align="center">
  <img src="docs/01-office-overview.jpg" alt="Isometric 3D office with ten team rooms, a kitchen, a lounge and the general manager's room in the centre" width="96%">
</p>

> The screenshots above were captured in **demo mode**, which simulates work without calling any model or spending tokens.

## What you can do

- **Give a task to the whole office.** The general manager reads it and either hands a small or medium job to a team's all-round agent in one step, or splits a bigger job across specialists.
- **Give a task straight to one agent** and skip the manager.
- **Watch it happen.** The agent walks to the manager, takes the task, goes back to their desk and works. Status bubbles, notifications and sounds tell you when something finishes or needs permission.
- **Chat with any agent** like in Antigravity's own panel, and see every tool call, file edit and command output as it happens — also for tasks you assigned from the panel.
- **Ask for status mid-task.** A short question such as "how far along are you?" is answered in seconds from the agent's log without interrupting its work.
- **Choose a model per agent** dynamically from `agy models` (Gemini 4 Hydrogen, Carbon, Neon, Orchestrator, etc.), or set them all at once.
- **Track usage** per agent per day, including cached tokens.
- **Add agents, teams and desks** from the panel, and attach existing local project folders.
- **Approve permissions in the panel** for commands or writes outside the allowed folders.

<p align="center">
  <img src="docs/02-tasks-and-chat.jpg" alt="Agents walking to the general manager's desk, with the task and tool calls shown in the chat panel" width="96%">
</p>

## The team

Ten rooms with three people each: two specialists and one "start-to-finish" agent (marked ⭐) who can handle a small or medium job alone. Sending small jobs to the all-round agent avoids hand-offs and repeated reading, which saves tokens.

| Team | Specialists | Start-to-finish ⭐ |
|---|---|---|
| Management | General Manager | — |
| Research | Market Researcher, Technical Researcher | Lead Researcher |
| Design | UI/UX Designer, Graphic Designer | Product Designer |
| Web | Web Designer, Frontend Developer | Full-Stack Web Developer |
| Mobile | Mobile Developer, Mobile App Engineer | Full-Stack Mobile Developer |
| Backend | Backend Developer, Database Engineer | Full-Stack Backend Engineer |
| Server & API | Server & DevOps Engineer, API Engineer | Platform Engineer |
| AI | AI Engineer, Machine Learning Engineer | End-to-End AI Engineer |
| Game Programming | Game Programmer, Game Engine & Graphics Programmer | Solo Game Developer |
| Game Characters & Art | Character Artist, Animation & Asset Artist | Art Director |

Each agent's role lives in `calisanlar/<id>/GEMINI.md` (written in Turkish; `AGENTS.md` is also supported by Antigravity). Agents can also spawn sub-agents via `invoke_subagent` for large, parallelisable jobs; small helper characters appear behind their desk while that happens.

<p align="center">
  <img src="docs/03-zoomed-rooms.jpg" alt="Zoomed-in view of rooms with name signs, the lounge and the kitchen" width="48%">
  <img src="docs/04-task-list.jpg" alt="Task history list" width="48%">
</p>

## Projects built by this office

These sites and apps were each produced by giving the office a single sentence-long brief. Every project has its own repository.

| | Project | Built by |
|---|---|---|
| [<img src="docs/projects/lemonade-brand-site.jpg" width="260">](https://github.com/berkayozdmr21/lemonade-brand-site) | **[Lemonade brand site](https://github.com/berkayozdmr21/lemonade-brand-site)** — scroll-animated promo site with a contact form and admin panel | Backend → Web → Frontend |
| [<img src="docs/projects/coffee-scrollytelling-site.jpg" width="260">](https://github.com/berkayozdmr21/coffee-scrollytelling-site) | **[Coffee scrollytelling site](https://github.com/berkayozdmr21/coffee-scrollytelling-site)** — a bean cracks, is ground, and fills a cup as you scroll | Full-Stack Web |
| [<img src="docs/projects/chess-coaching-website.jpg" width="260">](https://github.com/berkayozdmr21/chess-coaching-website) | **[Chess coaching website](https://github.com/berkayozdmr21/chess-coaching-website)** — 3D board and a scroll-driven Scholar's Mate | Full-Stack Web |
| [<img src="docs/projects/habit-tracker.jpg" width="260">](https://github.com/berkayozdmr21/habit-tracker) | **[Habit tracker](https://github.com/berkayozdmr21/habit-tracker)** — single-file offline app | Market Researcher → UI/UX → Full-Stack Web |
| [<img src="docs/projects/mars-colony-control.jpg" width="260">](https://github.com/berkayozdmr21/mars-colony-control) | **[Mars colony control](https://github.com/berkayozdmr21/mars-colony-control)** — colony management game | UI/UX → Graphic → Full-Stack Web → Frontend |
| [<img src="docs/projects/plant-growth-experience.jpg" width="260">](https://github.com/berkayozdmr21/plant-growth-experience) | **[Plant growth experience](https://github.com/berkayozdmr21/plant-growth-experience)** — a sprout grows into a tree through the seasons | Full-Stack Web |
| [<img src="docs/projects/ai-photo-studio.jpg" width="260">](https://github.com/berkayozdmr21/ai-photo-studio) | **[AI photo studio](https://github.com/berkayozdmr21/ai-photo-studio)** — web photo editor with local open-source AI | Technical Researcher → Product Designer → End-to-End AI Engineer → Frontend |

The agents' first versions were reviewed and fixed by hand afterwards (for example a broken headline wrap and AI-server setup issues), so treat the office as a fast first draft rather than a finished product.

## Getting started

Requirements:

- A recent **Node.js** (the server has no npm dependencies).
- **[Google Antigravity CLI (`agy`)](https://antigravity.google/docs/getting-started)** installed and signed in (run `agy` interactively once to authenticate). The server finds `agy` automatically (including `~/.gemini/bin/agy`); set `AGY_PATH` or `agyPath` in `ofis.config.json` if it cannot.
- Developed and tested on **Windows 11**. The launcher is a `.bat` file and process clean-up uses `taskkill`; other platforms are untested.

```powershell
git clone https://github.com/berkayozdmr21/ai-agent-office.git
cd ai-agent-office
.\baslat.bat          # or: node server.js
```

Open <http://localhost:4747>. The folders `veri/` (task history, chats, usage) and `projeler/` (what the agents build) are created automatically on first run.

### Try it without spending tokens

Tick **Demo** next to the task box. Agents then walk, "work" and finish with simulated tool calls, so you can explore the office without calling any model.

### Environment variables

| Variable | Purpose |
|---|---|
| `OFIS_PORT` | Change the port (default `4747`) |
| `OFIS_VERI` | Use a different data folder. Use a different port and data folder to run a second instance; two servers must not share one data folder. |
| `AGY_PATH` | Path to `agy` / `agy.exe` |

## How it works

1. A task goes to the **general manager**, a read-only Antigravity ACP call that produces a plan (JSON), or directly to one agent.
2. Each plan step runs in the chosen agent's own folder in a fresh Antigravity ACP (`agy acp --stdio`) session with its `GEMINI.md` workspace rules. Agents do not talk to each other; the short report of one step is passed to the next in the task text.
3. Output goes to `projeler/<project>/`. Large jobs can use a shared `SOZLESME.md` (contract) file.
4. The browser panel receives everything over server-sent events and draws the 3D office with CSS 3D transforms (no WebGL, no libraries) and A* path-finding for the walking.
5. Chat streams each reply from Antigravity ACP and resumes the agent's own session (`session/resume`) between messages, with permission prompts (`session/request_permission`) routed to the panel.

Main files:

```
server.js            Local server: scheduling, Antigravity ACP processes, chat, usage, SSE
public/              Panel: index.html, app.js, office3d.js (3D scene), style.css
ofis.config.json     Agents, teams, models, tool permissions
calisanlar/<id>/     One folder per agent; GEMINI.md is the job description
OFIS.md              Operating notes (Turkish)
baslat.bat           Windows launcher
```

## Cost and limits

- Agents use your **Google Antigravity account**; no API key is needed (unless you explicitly set `GEMINI_API_KEY`). Usage counts against your plan's quota / AI credits. The dollar figure in the panel is only an *API-equivalent estimate* — it is not a bill.
- Gemini 4 Neon / Orchestrator / Claude Opus use quota fastest, Gemini 4 Hydrogen Low/Medium the slowest. Each task starts a fresh session, so there is some overhead compared to one long conversation.
- Tasks within one plan run **one after another**, not in parallel.

## Safety

- The server listens on `127.0.0.1` only and rejects requests from other origins.
- Agents run in `default` ACP permission mode and never get unrestricted tool execution: `server.js` evaluates every `session/request_permission` request against the agent's allow-list (`read_file`, `write_file`, `edit_file`, `search_web`, `read_url_content`, narrow `run_command(<prefix>:*)` prefixes, `invoke_subagent`) and allowed workspace directories; anything outside asks for permission in the chat panel (or is denied in background tasks).
- Rules added to every task forbid publishing, sending messages, payments, live databases and deleting files, and tell agents not to read secrets (`.env`, keys, tokens).
- This is a guard-rail, **not a sandbox**: allowed commands such as `node`, `npm` or `python` can run code. Narrow the lists in `ofis.config.json` and keep folders with real money or customer data in `yasakKlasorler`.

## Known limitations

- Windows-first; not tested on macOS or Linux.
- Agent instructions and most UI text are in Turkish.
- Character name tags stay visible when zoomed out.
- Agents sometimes leave a dev server running after a task. The panel then shows a **"close background process"** button on that agent's chat.

## Author

Berkay Özdemir — [GitHub](https://github.com/berkayozdmr21)
