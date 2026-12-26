# Fieldnote

Fieldnote is a mini social feed built for the 3W Full Stack Internship assignment. Visitors can read the public feed. Users can create an account, post text or images, like posts, and leave comments.

## Run locally

Use Node.js 22 LTS, npm, and a running MongoDB server. From `backend`, copy `.env.example` to `.env` and set `JWT_SECRET` to a fresh value. Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. For local MongoDB, the example URI works with the default port.

| Directory | Commands |
| --- | --- |
| `backend` | `npm ci`, then `npm run dev` |
| `frontend` | `npm ci`, then `npm run dev` |

Open `http://127.0.0.1:5173`. The Vite development server proxies `/api` to port 4000. Use the app’s **Create account** screen and make a second account to demonstrate cross-user likes and comments.

## Deploy

1. **MongoDB Atlas.** Create a database user and allow the outbound network addresses shown by your Render service. Keep the Atlas connection string in Render’s environment variables. The app creates its indexes and uses the `users` and `posts` collections in the `fieldnote` database.
2. **Render.** Create a Blueprint from the public GitHub repository or create a Node Web Service with root `backend`, build command `npm ci`, start command `npm start`, and health check `/api/health`. Set `MONGODB_URI`, `MONGODB_DB=fieldnote`, `NODE_ENV=production`, and a fresh `JWT_SECRET` for a manual deployment. The Blueprint generates `JWT_SECRET` automatically. Set `CLIENT_ORIGINS` to the exact frontend origin once it’s assigned. The API health endpoint should return `{"status":"ok"}`.
3. **Vercel.** Import the same repository, select `frontend` as the Root Directory, and use the Vite preset. `frontend/vercel.json` routes same-origin API requests to the deployed Render service. Update the rewrite destination if you deploy your own Render service. Add your frontend origin to Render’s `CLIENT_ORIGINS`. For Netlify, use `frontend` as the base directory, `npm run build` as the build command, and `dist` as the publish directory. Set the public `VITE_API_ORIGIN` build variable to your Render origin without the `/api` suffix.

## Implementation

- A post accepts up to 500 characters, a JPEG, PNG, WebP or GIF up to 3 MB, or both. The API serves image bytes separately and loads comments on demand.
- The public feed fetches 12 posts at a time using a cursor based on creation time and document ID. It includes the author, reaction names, and counts.
- Accounts use bcrypt password hashing and short-lived signed bearer tokens. Likes are atomic and idempotent, and each comment stores its author’s username with a timestamp. The UI updates like counts immediately and rolls back failed requests.
- Images and reactions are embedded in the post document, keeping the data model to two collections. React and plain CSS power the responsive interface.

## Submit

Use the [Round 1 Task Submission Form](https://forms.gle/eriRaMuN8Tu6t4Rs7) by **27 December 2026**. Have the public GitHub repository URL and live frontend URL ready. Keep the Render backend URL available for any backend field. The app supports account creation directly from the live frontend.
