# A run folder an ended run left

Repo rule: this is how this repository's test runs start and end, and no app behavior reads it.

Each run's private temp folder is `infinitary-runs/<kind>-<process number>-…` in the computer's own temp folder,
and the next run on the computer clears the ones whose run has ended (`tests/helpers/runTempRoot.ts`).

- A folder in it that a test made read-only is opened first, never through a link, so it goes too.
  A test does that on purpose to have a write refused, and one that fails or is killed before it opens the folder again leaves it so.
  On a Mac Node's `rmSync` then reports ENOTEMPTY on the whole run folder, though nothing still writes there.
- A folder that still cannot be cleared stops no run: the run prints `Could not clear <folder> (<error>); kept it for the next run.` and starts its tests.
- The run whose own test left a folder read-only names it as its leftover and clears it, as it does any other.
- Runs started together clear the same folder safely, and one whose shared `infinitary-runs` another run has just removed makes it again.

`rmSync` waits between its `maxRetries` tries only for whole seconds: with the default `retryDelay` of 100 ms it tries again at once.

`tests/run-temp-root.test.ts` drives each of these through real runs, the folder nothing can clear on a Mac alone.
