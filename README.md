# MatchRoom

Anonymous multiplayer party voting game with room codes and anonymous room comments.

## GitHub files (all in repository root)

Keep these six files directly in the repository root:
- `package.json`
- `server.js`
- `index.html`
- `style.css`
- `app.js`
- `README.md`

## Render deployment
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Root directory: leave blank
- Environment: no variables required

Use one Render instance. Room state is held in memory and will be cleared if the service restarts or redeploys. Do not scale to multiple instances without shared storage and a Socket.IO adapter.
