# The words judge on a Claude sign-in

`--judge-claude <model>` names a Claude model for the call replay's words judge (`docs/live-voice.md`,
"The words judge"),
asked through the computer's own Claude sign-in,
on plan allowance,
as the scoring scripts ask it (`scripts/live-voice/claudeJudge.ts`).
The replay scores it first, as any judge model, and holds no call when it is under the floor.
On the 103 labelled cases `claude-sonnet-5-5` met the floor in 8 of 8 scorings, each question at 0.9 or more in precision, recall and accuracy.
A replay whose judge falls under the floor holds no call and is started again.
