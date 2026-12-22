# All AI beta (admin only)

A phone-call style version of the Resource Assistant at `/admin/ai-beta/`. Only signed-in admins can open it. Nothing is emailed, saved to Supabase or sent to staff. Plan: PRD-08 (project files).

## How it works

- **ElevenLabs Agents** handles the microphone, the voice, turn-taking and interruptions. The browser library is vendored at `site/talk/vendor/elevenlabs-client.js` (`@elevenlabs/client`, MIT). It is public; the gate is on the server routes, which hand out conversation tokens only to admins or password holders.
- **Claude Haiku** is the agent's brain, chosen inside ElevenLabs (`claude-haiku-5-5`, with `claude-haiku-4-5` as a fallback if ElevenLabs refuses that id).
- **`server/lib/ai-beta.mjs`** builds the agent's instructions from `site/data/assessment.json`. It creates the agent and its tools in ElevenLabs on first use, and updates them when the questions change. It also checks every answer the agent proposes.
- The agent changes the page only through **client tools** (`site/talk/talk.js`, shared by both pages): `record_answer`, `set_display`, `set_name`, `show_recap`, `confirm_recap`, `get_results`, `urgent_notice`, `send_plan_email`, `scroll_screen` and `set_captions`. Each answer goes to `/api/admin/ai-beta/answer`, which accepts only the question's own option codes and only questions whose follow-up rules apply. When a parent answer changes, the follow-ups that no longer apply are dropped.
- **Results** come from the same engine and directory as the Resource Assistant, and only after the recap is confirmed. The transcript flags any phone number or price the agent said that wasn't in those results.

## Settings (Vercel)

| Name | What it does |
|---|---|
| `ELEVENLABS_API_KEY` | Required, and already set for the natural voice. The key needs access to ElevenLabs Agents. |
| `ELEVENLABS_VOICE_ID` | The same voice as the rest of the site. |
| `V360_AI_BETA_LLM` | Optional. Forces one ElevenLabs model id, such as `claude-haiku-4-5`. |
| `V360_AI_BETA_TTS_MODEL` | Optional: `eleven_flash_v2` (default) or `eleven_turbo_v2`. ElevenLabs only allows these two for English agents, so any other value is ignored. |
| `V360_AI_BETA_AGENT_ID` | Optional. Use this existing agent instead of finding it by name. |

## Limits

- **Cost:** ElevenLabs bills agent minutes (about $0.08 to $0.10 a minute) plus the Claude tokens. A 10-minute test costs roughly $1.
- **Two voices:** a screen reader and the agent can talk at once. Screen reader users stay on the Resource Assistant for now.
- **Data:** audio and transcripts go to ElevenLabs and, through it, to Anthropic. ElevenLabs keeps conversation history in its dashboard unless retention is turned off there. Don't use it with real participants until the HIPAA question is settled.

## The password page on the main site (/talk/)

The same assistant runs at `/talk/` for testers who know the password.

- `V360_TALK_PASSWORD` (Vercel only, never in this repo): the page's password. Without it the page says it isn't switched on. Changing it signs everyone out.
- The password is checked on the server: 5 tries per 15 minutes per address, 60 an hour in total. A correct password sets a signed, HttpOnly cookie for 12 hours, scoped to `/api` (so the voice Vision Assessment can use it too).
- Each start is a paid voice call: 12 starts an hour per address and `V360_TALK_DAILY_STARTS` (default 40) a day in total. These counts are kept per server copy, so treat them as a brake, not an exact cap.
- Everyone is asked for the password here, signed-in admins too. The admin page (/admin/ai-beta/) keeps using the admin sign-in.

## What's on the screen

- The opening line always says it's an AI, to talk naturally, and that the person can interrupt.
- The assistant's words are shown and the spoken word is lit up (timing from ElevenLabs when it sends it, otherwise a steady pace). "Hide the words" turns this off.
- "Scroll up", "scroll down", "show my answers", "show the suggestions" move the screen (`scroll_screen`). Escape ends the call.

## Email

After the suggestions, the agent offers to email them. It reads the address back letter by letter, says exactly what will be sent, and only after a clear yes calls `send_plan_email`. The server also refuses unless the answers were confirmed and the suggestions shown, checks the address and the email allowlist, and allows 5 emails an hour per address. The email is saved as a conversation ("All AI voice") and goes through the same queue as the Resource Assistant's plan email, so it shows in Conversations and the Email log.

## The Vision Assessment by voice (/assessment/?ai=1)

The same password opens a voice version of the full-screen Vision Assessment, even while the full-screen test isn't live for the public.

- A second ElevenLabs agent ("Vision 360 All AI vision check", tools tagged `v360-vision-tools-1`) does the talking. `V360_AI_VISION_AGENT_ID` pins an agent made by hand.
- The page works as it always does: it picks what to show, and the server scores every answer. The agent only sees the screen's title, instructions, the line the page would have said, and its buttons (`get_screen`). It passes on the person's exact words (`give_answer`) or presses a button (`press_button`), and can change the colors and text size (`set_display`).
- The agent is never given the phrase or picture being tested, so it can't give the answer away or mark it right. Its prompt also tells it not to guess, hint or confirm.
- The page doesn't speak or listen itself in this mode. It skips the speaking-speed and "words lit up" tests, which need the page's own voice; the agent's captions light up each word anyway.
- The check API accepts these requests only with the `X-V360-AI: 1` header plus a valid password cookie. An admin sign-in alone doesn't open it.

## Face distance from the camera (voice Vision Assessment)

The reading and picture tests assume the person sits about two feet (61 cm) from the screen. In the voice version the agent offers, once, to check this with the front camera, and only turns it on after a yes. There's also a "Check my distance with the camera" button.

- How: the iris is about 11.7 mm across in almost all adults. MediaPipe Face Landmarker (iris points) measures it in the picture, and the distance follows from the camera's angle of view. A web page can't know that angle, so it assumes about 60 degrees, a typical laptop or tablet front camera. Expect it to be off by up to about a fifth. Good means about 18 to 33 inches.
- Privacy: frames are read in the browser and thrown away. No video or picture is recorded or sent. Only the distance in centimetres goes with each answer (`distance_cm` on a trial), and staff see "face about N inches from the screen" under Noticed, plus "sat closer/farther" when it was outside that range.
- Files: the MediaPipe library (Apache 2.0, pinned to 1.5.0) loads from jsDelivr and the face model from Google's storage, only when the camera is turned on. They're not kept in this repo because the library alone is about 14 MB.
- `/assessment` now allows the camera in its Permissions-Policy (`camera=(self)`); every other page still blocks it.
