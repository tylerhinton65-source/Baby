# Baby Tracker setup

## 1. Put it online (GitHub Pages)
1. On GitHub, the repo `baby` holds these files.
2. Repo **Settings → Pages** → Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)** → Save.
3. After a minute it's live at `https://tylerhinton65-source.github.io/baby/`.

## 2. Make the shared database (Supabase, free) — about 10 minutes
1. Go to **supabase.com** → sign up → **New project**. Name it `baby`, pick any strong database password (you won't need it in the app), region **West US**.
2. When it finishes, open **SQL Editor** → **New query** → paste everything in `supabase-setup.sql` → **Run**. You should see "Success".
3. **Authentication → Users → Add user → Create new user**: enter a family email + password, and check **Auto Confirm User**. You'll both use this one login.
4. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up" so nobody else can make an account.
5. **Project Settings → API Keys** (or **Connect**): copy
   - the **Project URL** (looks like `https://abcd1234.supabase.co`)
   - the **Publishable key** (`sb_publishable_…`) — or the **anon public** key on older projects.
   Never use the *secret* / *service_role* key in the app.

## 3. Each phone
1. Open the GitHub Pages link in **Safari**.
2. Tap **Share → Add to Home Screen**.
3. Open the app → **Settings → Set up sync** → paste the URL and key, enter the family email + password → **Connect**.
4. Settings → "Your name" → `Tyler` or `Lauren`, so the log shows who did what.

On the first phone, add Caleb, then connect sync. On the second phone, tap **Set up sync** on the welcome screen instead of adding him again — he'll come over.

## Notes
- Works with no signal; changes upload when you're back online (the dot top-right: green = synced, orange = waiting, red = problem).
- The data lives in your Supabase project, not on GitHub. The code on GitHub has no personal data in it.
- A free Supabase project pauses after about a week with no use at all; daily logging keeps it awake. If it ever pauses, hit **Restore** in the Supabase dashboard.
- Settings → Backup → Export saves a full copy any time.
