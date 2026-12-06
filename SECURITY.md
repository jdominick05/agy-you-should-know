# Security

Do not open a public issue for a vulnerability. Use GitHub Security Advisories
("Report a vulnerability") on `jdominick05/agy-you-should-know`, or contact the
maintainer through the GitHub profile. Include the affected version, the
smallest reproduction, and the impact.

Never include a live token, key, session ID, transcript excerpt, machine path,
or personal data in a report, issue, PR, commit, or command. If a credential
was exposed, revoke it first, then report the exposure.

## Scope reminder

The side observer sends up to `maxTranscriptChars` characters of a session's
flattened `transcript.jsonl` to `agy` using `observerModel` (default
`gemini-4-hydrogen-low`, or `session` to match the conversation's model).
Use `/ysk projects add <abs-path>` and `/ysk exclude add <abs-path>` to bound
which workspaces are observed; sessions outside scope are skipped before the
transcript is read.
