# Scribbler

[Open Scribbler on Vercel](https://scribblernotebook.vercel.app/)

[View our presentation on Scribbler](https://youtu.be/uJGlPWqyV98)

![Scribbler homepage with a preview of handwritten calculus notes on graph paper](docs/images/scribbler-home.png)

Scribbler is a browser notebook for handwritten notes and study. Create and organize folders and notes from the library, search and sort notes, and move them with drag-and-drop or bulk actions. Add note tags and bookmarks, then make page-linked flashcards or short-answer practice questions for manual review. Notes save automatically in the current browser; deleted notes remain recoverable in Trash until you empty it. The editor supports ink, line, rectangle, and circle drawing, text boxes, page thumbnails, page reordering, duplication and deletion with undo, local page imports, PDF export, keyboard shortcuts, and two-finger pan and zoom. Tool keys default to Q/W/U/E/R/T/Y and can be changed in the in-editor shortcut guide; these preferences stay in this browser. Save failures explain when browser storage is full or unavailable. The library can export and restore a full Scribbler backup, including Trash and study material.

## Run locally

Requires Node.js 22 or newer.

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). Use `npm run build` to create a production build and `npm start` to serve it.

## How it fits together

- `app/` defines the landing page, library, and note routes.
- `components/editor.tsx` coordinates pages, tool settings, import/export, and save feedback. `components/ink-canvas.tsx` handles drawing, text boxes, selection, and page panning.
- `lib/ink.ts` holds drawing and hit detection. `lib/files.ts` renders local imports and PDFs. `lib/notebooks.ts` owns the notebook model and IndexedDB transactions.

Select the active Eraser again to choose between removing a whole stroke and erasing only the part you touch. Undo and redo apply to page edits on the current page and reset when the editor closes. Imported page images and tool settings are local to this browser profile and site address; they do not sync to other devices. Use **Back up** in the library to save a portable `.scribbler` archive, and **Restore** to merge one into the current library.

## AI tutor

Open **AI tutor** in the editor or select strokes or text boxes with Lasso and choose **Ask AI**. Sign in to use either tutor mode. Live mode allows five questions per signed-in user in a rolling 24-hour window. Production also allows five questions per client IP in that window and 25 questions across the deployment per UTC day. An accepted live question counts even if the reply fails. The live panel shows the remaining account allowance and when the next slot opens. The library and note editor are available without signing in.

The demo returns sample replies without using the live allowance. It receives the current question, page count, and optional selection page number. Note images and handwriting stay in the browser. Live mode sends rendered note pages to Amazon Nova Lite after first-send consent. Chat lasts until you leave or reload the note, or sign out. See the [tutor context decision](docs/adr/0006-on-demand-ai-tutor-context.md) and [account and allowance decision](docs/adr/0007-tutor-auth-and-allowance.md).

### Configure Clerk and Upstash

1. Use the keys for the existing **Scribbler-Notebook** Clerk app. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` in `.env.local`. The linked Clerk CLI can pull the development keys with `npx -y clerk@latest env pull`. Clerk’s prebuilt pages use the sign-in methods enabled for that instance.
2. For live mode, create or connect a persistent Upstash Redis database. Supply `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` using the standard token so the server can record questions.
3. Set the Clerk variables in each Vercel environment. Set the Redis variables wherever live mode is enabled and use separate databases for development and production.

### Enable Nova Lite on Vercel Preview or Production

1. In AWS Settings, confirm the selected Region and check your credits in **Billing**. Verify in-Region support for **Amazon Nova Lite** (`amazon.nova-lite-v1:0`) and try a sample prompt in Bedrock Playground.
2. Enable OIDC federation with the Team issuer. Keep Preview protected with **Vercel Authentication** while testing.
3. Publish a numbered Bedrock Guardrail version in the selected Region. Start with Medium blocking for harmful text in questions and replies and for harmful images in note pages. Set prompt attack blocking to High on text and image inputs. Anonymize email addresses, phone numbers, US Social Security numbers, and credit card numbers in text. Use “The tutor couldn’t respond safely. Try rephrasing your question or removing sensitive content.” as the blocked message for inputs and outputs. Image filters have limited coverage for text within images, so use throwaway notes for preview checks. [AWS image filters](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-mmfilter.html)
4. Follow [Vercel's AWS OIDC guide](https://vercel.com/docs/oidc/aws) to configure the IAM provider and a narrowly scoped role. Create a role for the desired Vercel environment with the exact trust subject `owner:<TEAM>:project:<PROJECT>:environment:<preview-or-production>` and audience `https://vercel.com/<TEAM>`. Scope `bedrock:InvokeModelWithResponseStream` to `arn:aws:bedrock:<REGION>::foundation-model/amazon.nova-lite-v1:0` and `bedrock:ApplyGuardrail` to the selected Guardrail ARN. Require the exact numbered version with the IAM `bedrock:GuardrailIdentifier` condition and explicitly deny inference if it is missing or different. [AWS IAM policy example](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions-id.html)
5. In **Settings → Environment Variables**, turn on [automatic exposure of system environment variables](https://vercel.com/docs/environment-variables/system-environment-variables). Add these variables to **Preview** or **Production**, as appropriate:

   ```text
   AWS_REGION=<selected AWS project Region>
   AWS_ROLE_ARN=<OIDC role ARN scoped to this Vercel environment>
   AWS_BEDROCK_GUARDRAIL_ID=<guardrail ID or ARN>
   AWS_BEDROCK_GUARDRAIL_VERSION=<numbered version>
   NEXT_PUBLIC_AI_TUTOR_MODE=live
   AI_TUTOR_ENABLED=true
   ```

   Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for that environment as well. Production uses its own quota keys, so it can share a Redis database with Preview. For Production, also set `TUTOR_QUOTA_HASH_SECRET` to a unique secret generated with `openssl rand -hex 32`.

6. For a Production rollout, verify the Production role trusts only the production Vercel environment, deploy the production branch, and redeploy after setting the variables. Confirm that signed-out requests cannot invoke the tutor. Sign in with a throwaway note and verify consent, streamed replies, follow-up questions, and the five-per-user/per-IP and 25-per-day limits. Check that benign study material works, Guardrails block flagged text and images, and synthetic PII is masked in text. Check AWS Settings → Billing after the smoke test.

OIDC gives the function temporary credentials. Live mode requires `VERCEL_ENV` to be `preview` or `production` and the server enable flag. Local development uses the demo. Keep Bedrock model invocation logging off for note content. To pause live inference, disable the live flags and redeploy. Revoke the role's Bedrock permission to stop older deployments immediately.

## Vercel

Import the repository as a Next.js project and configure Clerk and Upstash as described above. See [Next.js on Vercel](https://vercel.com/docs/frameworks/full-stack/nextjs).
