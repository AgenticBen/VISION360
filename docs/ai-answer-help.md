# AI answer help (Claude Haiku)

When the rules in `server/lib/understand.mjs` can't tell which choice a spoken or typed answer means, the assistant can ask Claude Haiku to pick one of that question's existing choices. It never writes what the assistant says, never changes routing rules, and never answers a question other than the current one.

## The switch

Admin › Estimated costs › **AI answer help**: Off, Shadow or On. It takes effect within a minute with no redeploy, and it wins over `V360_AI_UNDERSTANDING`. It can't be switched on until `ANTHROPIC_API_KEY` is set in Vercel. Each change is written to the change log.

## Vercel environment variables

| Variable | Values | Default | What it does |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | key | none | Credential for Claude. With it set, Claude is the provider. |
| `V360_AI_UNDERSTANDING` | `off`, `shadow`, `on` | `off` | Used only until the admin switch is first set.  `shadow` calls the model and logs what it would have picked, but never uses it. |
| `V360_AI_QUESTIONS` | comma list of question ids | all eligible | Narrows AI to just these questions. A question can opt out with `"ai_assist": false` in its workflow. |
| `V360_AI_MODEL` | model id | `claude-haiku-5-5` | Model to call. |
| `V360_AI_TIMEOUT_MS` | milliseconds | `2500` | After this, the rules' answer stands. |
| `V360_AI_OPENING` | `on` | off | Lets AI pull answers out of the opening sentence. |
| `V360_AI_EMAIL` | `off` | on | Haiku reads every spoken or typed email address first, including a correction said during the read-back; the rules only read it if Haiku finds nothing or fails. The read-back, the yes/no and the correction loop stay rule-based. Set `off` to stop it. |
| `V360_AI_PROVIDER` | `anthropic`, `gateway` | `anthropic` when the key is set | `gateway` uses the older Vercel AI Gateway path (Gemini). |

Never eligible: free-text answers (name, email, phone, address, date, consent), yes/no questions, `age_band` and `county`.

## What happens to an AI reading

- Only the current question's text, its choices, and up to 600 characters of what the person said are sent. No name, email, session id or IP.
- The reply is held to a JSON schema whose codes are that question's choices, and checked again in code.
- High confidence: saved as proposed and said back by name ("Okay, I've noted "a lot"").
- Medium confidence: read back first ("I think you mean "a lot". Is that right?"). A yes saves it, a no re-asks with the choices.
- Low confidence, refusal, error or timeout: the person hears the normal re-ask. Nothing is retried.
- The final recap still needs a clear yes before anything is suggested or sent.

## Cost

Admin › Estimated costs shows calls, tokens, measured dollars, cost per conversation, average reply time and failures for the last 30 days. Dollars come from each reply's own token counts and the price table in `ai-understanding.mjs` (Haiku 5.5: $0.10 in / $0.50 out per million tokens). The Anthropic Console is the bill of record; set a workspace spend limit there as the hard cap.

Known limit: the costs page reads the same counters as the dashboard, which undercount on Vercel until P0-08e (dashboard counts) is fixed.

## Rollout

1. Admin switch to Shadow.
2. Compare the logged readings with what people meant. Pass bar: 90% right at high confidence, and mis-heard speech comes back unclear.
3. Lions approves the line telling people an AI service may process spoken answers.
4. Admin switch to On. Roll back with the same switch; no deploy needed.
