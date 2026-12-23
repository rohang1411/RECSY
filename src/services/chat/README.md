# Chat (phone Q&A)

Turns a question and retrieved passages into a cited answer.

**Entry points:** `AskQuestionUseCase` in `ask-use-case.ts` serves `POST /api/ask`. `runPhoneQnaStream` in
`answer-stream.ts` is the production answer path; `runPhoneQnaCollected` is the same path for offline callers.

**Flow:** retrieve, check the evidence is good enough to answer (`crag-gate.ts`, `abstention-model.ts`), stream the
model's answer, keep only citation tags that point at retrieved passages (`citation-stream-guard.ts`), then resolve
them to source links (`citations.ts`) and flag unsupported numbers (`consistency-check.ts`).

**Watch out**

- `answer.ts` also holds a buffered path. Change both, or neither: `answer-parity.test.ts` pins the difference.
- `CHAT_SHORT_CITATION_IDS` changes what the model sees. Run `pnpm eval:answers` before turning it on.
- Editing a prompt fails a test until you run `pnpm eval:triggers --write`.

**Test:** `pnpm test:chat`. **Measure:** `pnpm eval:answers`.
