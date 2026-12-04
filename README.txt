ALBANY MIDDLE SCHOOL AI CLUB - SETUP
====================================

FILES
  index.html     Student site (register / sign in, Home, Classes, assignments, code editor, club chat, messages)
  teacher.html   Teacher portal (asks for the 32-character teacher password)
  student.js     Student site code
  teacher.js     Teacher portal code
  common.js      Shared code (Supabase connection, Code Helper, live preview)
  styles.css     Design for both pages
  config.js      Your Supabase URL and publishable key (already filled in)
  supabase.sql   Database setup (run once in Supabase; safe to run again)

TEACHER PASSWORD
  wiyDMQ42jdfyMTmBzMZP6Dhoyu9GV9VN
  It is stored in supabase.sql (the database), not in the website files,
  so students can't find it with View Source. To change it, edit it in
  supabase.sql and run the file again.

SUPABASE SETUP (one time)
  1. Supabase > SQL Editor > New query > paste ALL of supabase.sql > Run.
     This also confirms every account automatically (fixes "Email not confirmed").
  2. Authentication > Sign In / Providers:
       - Email: "Confirm email" OFF, then Save.
       - "Allow anonymous sign-ins" ON, then Save (the teacher portal needs it).
  3. Never put the service_role / sb_secret_ key in any of these files.

HOSTING
  Upload the whole folder (all 8 files together) to Vercel, Netlify or
  GitHub Pages. Students open index.html, teachers open teacher.html.

NOTES
  - Student passwords are stored so teachers can see them on the Students
    page. Tell students to use a password just for AI Club.
  - Students who registered before this version show "not saved yet" until
    they sign in again.
