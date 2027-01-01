# ClaimLab — Setup Guide (run it on another computer)

This guide takes a computer that has never run ClaimLab to a working
application in about 10 minutes. It works on **Windows, macOS and Linux**.

You will run two programs side by side:

| Part | What it is | Address |
|---|---|---|
| **Backend (API)** | Python / FastAPI — the five-agent adjudication pipeline, login, review queue, SQLite database | `http://127.0.0.1:8000` |
| **Frontend (UI)** | React / Vite web app — what you use in the browser | `http://127.0.0.1:5173` |

No API keys, cloud accounts or databases need to be installed. The database is
a local SQLite file that is created for you.

> Prefer containers? See [Option B: Docker](#option-b-docker-one-command)
> instead of steps 2–5.

---

## 1. Install the prerequisites (once per computer)

| Tool | Version | Download | Check with |
|---|---|---|---|
| Git | any recent | <https://git-scm.com/downloads> | `git --version` |
| Python | **3.10 – 3.13** (3.12 or 3.13 recommended) | <https://www.python.org/downloads/> | `python --version` |
| Node.js | **18, 20, 22 or newer** (LTS recommended) | <https://nodejs.org/> | `node --version` and `npm --version` |

About 1 GB of free disk space is needed for the Python and Node packages.

**Windows notes**

- In the Python installer, tick **"Add python.exe to PATH"**.
- If `python` opens the Microsoft Store or is "not found", use `py` instead of
  `python` in every command below (for example `py -m venv .venv`).
- Use **PowerShell** (not the old Command Prompt) for the commands below.

**macOS / Linux notes**

- Use `python3` instead of `python` if `python` is not found.
- On Debian/Ubuntu you may need `sudo apt install python3-venv` first.

---

## 2. Get the code

```bash
git clone https://github.com/kirrangv-collab/claim_adjudication.git
cd claim_adjudication
```

The repository is public, so no GitHub login is needed. (No Git? Download the
ZIP from the GitHub page via **Code → Download ZIP**, unzip it and open a
terminal in the unzipped folder.)

All remaining commands are run **from this project folder** unless stated.

---

## 3. Set up the backend (once)

Create an isolated Python environment and install the packages (takes 1–3 minutes):

**Windows (PowerShell)**

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

**macOS / Linux**

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

When the environment is active your prompt starts with `(.venv)`.

> **Windows: "running scripts is disabled on this system"** when activating?
> Run this once, then activate again:
> `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`

Create the database (writes `data/claimlab.db`):

```bash
python -m alembic upgrade head
```

---

## 4. Create login accounts (once)

Self-registration is disabled by design, so accounts are created from the
terminal. Choose **one** of the options (or both).

### Option 1 — Demo accounts (quickest)

Creates two reviewer accounts, `demo-maker` and `demo-checker`, sharing the
password you choose (at least 8 characters):

**Windows (PowerShell)**

```powershell
$env:CLAIMLAB_PUBLIC_DEMO = "true"
$env:CLAIMLAB_DEMO_PASSWORD = "try-claimlab"
python scripts/seed_demo.py
```

**macOS / Linux**

```bash
CLAIMLAB_PUBLIC_DEMO=true CLAIMLAB_DEMO_PASSWORD=try-claimlab python scripts/seed_demo.py
```

Expected output: `Demo accounts: created demo-maker, created demo-checker.`

### Option 2 — Your own accounts

```bash
python scripts/create_user.py --username alice --role reviewer
python scripts/create_user.py --username bob   --role reviewer
python scripts/create_user.py --username admin --role admin
```

Each command asks for a password (at least **12 characters**; nothing is shown
while you type). Why two reviewers? ClaimLab enforces **maker–checker**: the
person who submits a case to the review queue cannot also decide it.

---

## 5. Start the application

You need **two terminals**, both opened in the project folder. Keep both running.

### Terminal 1 — backend

**Windows (PowerShell)**

```powershell
.\.venv\Scripts\Activate.ps1
# Optional: show one-click demo logins on the sign-in page (if you used Option 1)
$env:CLAIMLAB_PUBLIC_DEMO = "true"; $env:CLAIMLAB_DEMO_PASSWORD = "try-claimlab"
python -m backend
```

**macOS / Linux**

```bash
source .venv/bin/activate
# Optional: show one-click demo logins on the sign-in page (if you used Option 1)
export CLAIMLAB_PUBLIC_DEMO=true CLAIMLAB_DEMO_PASSWORD=try-claimlab
python -m backend
```

Wait for `Uvicorn running on http://127.0.0.1:8000`.

### Terminal 2 — frontend

```bash
cd frontend
npm ci          # first time only (installs packages, ~10 s)
npm run dev
```

Wait for `Local: http://127.0.0.1:5173/`.

### Open the app

Go to **<http://127.0.0.1:5173>** in your browser and sign in
(with demo mode on, just click **Use demo-maker** and then **Sign in**).

---

## 6. Check that it works (2 minutes)

1. On **Case review**, click **Next** in the *Load a case* box (it loads the
   first ready-made case and runs it).
   You should see **"Library case A01 expects APPROVE — the final outcome
   matches"** and **"Straight-through processing — Finalised: APPROVE"** with
   a calibrated confidence of about **0.990**, and five agent tabs
   (Policy Logic → Clinical Evidence → Knowledge Linker → Reconciliation →
   Confidence).
2. Optional automated checks (in a third terminal with the environment active):

   ```bash
   python -m pytest -q                  # expect: 157 passed, 2 skipped
   python scripts/run_test_cases.py     # expect: PASS 46, SAFE-ABSTAIN 5, CONSERVATIVE 0, FAIL 0
   ```

3. API health check (any terminal):
   `curl http://127.0.0.1:8000/api/v1/health` (Windows PowerShell: `curl.exe …`)
   → `"status":"ok"`.

For a full walkthrough of every screen and 51 test scenarios, continue with
[testing_guide.md](testing_guide.md).

---

## 7. Everyday use

| Task | Command |
|---|---|
| **Start again later** | Terminal 1: activate the environment (`.\.venv\Scripts\Activate.ps1` or `source .venv/bin/activate`), then `python -m backend`. Terminal 2: `cd frontend` then `npm run dev`. |
| **Stop** | Press `Ctrl+C` in each terminal. |
| **Get the latest code** | `git pull`, then (environment active) `python -m pip install -r requirements.txt`, `python -m alembic upgrade head`, and `cd frontend` + `npm ci`. |
| **Start with an empty database** | Stop the backend, delete `data/claimlab.db`, run `python -m alembic upgrade head`, and create the accounts again (step 4). |

### Optional settings

Set these as environment variables **before** `python -m backend`
(PowerShell: `$env:NAME = "value"`; macOS/Linux: `export NAME=value`).

| Variable | Purpose |
|---|---|
| `PORT` | Backend port (default `8000`). |
| `CAF_MODEL_API_KEY` | Google Gemini key. Turns on the optional LLM comparison engine and the Agent 1/5 text assists. Everything works without it. |
| `CLAIMLAB_STP_APPROVE_THRESHOLD` / `CLAIMLAB_STP_DENY_THRESHOLD` | Confidence needed for automatic APPROVE (default 0.90) / DENY (default 0.95). |
| `CLAIMLAB_STP_ENABLED` | `false` sends every case to the human review queue. |
| `CLAIMLAB_RATE_LIMIT_REQUESTS` | Write requests per minute per IP (default 60). Raise it for heavy testing. |

The full list is in [backend/config.py](backend/config.py) and the
[README](README.md#run-locally).

---

## Option B: Docker (one command)

Use this if the computer has **Docker Desktop** (or Docker Engine with Compose)
and you would rather not install Python and Node. It also starts PostgreSQL,
the **Qdrant** vector database and the **Neo4j** knowledge graph. It needs
about 4 GB of free RAM, and the first build takes 5–10 minutes.

1. Get the code (step 2).
2. Create a file named `.env` in the project folder with your own passwords
   (any long random values; the file is git-ignored):

   ```ini
   CLAIMLAB_DB_PASSWORD=choose-a-long-db-password
   CLAIMLAB_JWT_SECRET_KEY=choose-a-long-random-secret-of-32-plus-characters
   CLAIMLAB_NEO4J_PASSWORD=choose-a-long-neo4j-password
   ```

3. Build and start:

   ```bash
   docker compose up -d --build
   docker compose ps            # wait until api shows "healthy" and web is "running"
   ```

4. Create a login (asks for a 12+ character password):

   ```bash
   docker compose exec api python scripts/create_user.py --username alice --role reviewer
   ```

5. Open **<http://127.0.0.1:8080>**.

Stop with `docker compose down` (your data is kept). `docker compose down -v`
also deletes the database. Docker uses ports **8000** and **8080**, so stop the
non-Docker version first if it is running.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `python` not found / opens the Microsoft Store | Windows: use `py`, or reinstall Python with "Add python.exe to PATH". macOS/Linux: use `python3`. |
| `Activate.ps1 cannot be loaded … running scripts is disabled` | `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`, then activate again. |
| `ModuleNotFoundError: No module named 'fastapi'` (or similar) | The environment is not active. Activate it (step 3) in that terminal, then retry. |
| `pip install` fails building `numpy`, `bcrypt` or `psycopg` | Your Python is too new or too old for the prebuilt packages. Install Python 3.12 or 3.13 and recreate `.venv`. |
| Sign-in page says **"Could not reach the API"** | The backend (terminal 1) is not running or crashed — check that terminal, then reload the page. |
| **"Incorrect username or password"** | Re-run step 4. To reset the demo password, run `seed_demo.py` again with the new password. |
| `[Errno 10048]` / `address already in use` on port 8000 | Another program uses port 8000. Start the backend with `PORT=8010` (PowerShell: `$env:PORT = "8010"`), and start the frontend with `VITE_API_URL=http://127.0.0.1:8010` (PowerShell: `$env:VITE_API_URL = "http://127.0.0.1:8010"`) before `npm run dev`. |
| Port 5173 in use | Vite automatically picks the next free port (5174, …); use the address it prints. |
| `429 Too Many Requests` | More than 60 write requests per minute. Wait a minute, or set `CLAIMLAB_RATE_LIMIT_REQUESTS=1000` for testing. |
| `npm ci` fails | Make sure you are inside the `frontend` folder and Node is 18+. Delete `frontend/node_modules` and retry. |
| Docker: `required variable CLAIMLAB_DB_PASSWORD is missing` | The `.env` file is missing or not in the project folder (Option B, step 2). |

---

## Using it from other devices on your network (optional)

By default everything listens on `127.0.0.1`, so only the computer running it
can open the app. To let a phone or another laptop on the **same trusted
network** use it:

- Frontend: run `npm run dev -- --host 0.0.0.0` (from the `frontend` folder)
  and open `http://<this-computer's-IP>:5173` on the other device. The backend
  stays on `127.0.0.1`: the frontend forwards `/api` requests to it.
- Allow port 5173 through the computer's firewall if prompted.

This is a development setup with research-prototype safeguards. Do not expose
it to the internet this way, and never enter real patient data.
