# Run evidence index

All files in this directory and its subdirectories are run evidence kept as written
by the crew. Do not edit them to fix wording or missing links; renderer and report
fixes go in `src/` and `docs/`, and any regenerated report is a separate new file.

| Path | What it is |
| --- | --- |
| `2026-12-20.jsonl` | Short live validation log from 20 Dec 2026 (before the overnight shift). |
| `2026-12-21.jsonl` | **Submitted 6.5-hour unattended shift log**, 21 Dec 2026 00:32:35–07:02:35 IST (logical night `2026-12-21`), 858 events. |
| `2026-12-21/` | Evidence bundle for that shift: unedited `MORNING_REPORT.md`, derived `MORNING_REPORT.regenerated.md`, `plan.json`, `results/*.json`, `checkpoints/*.json`, `nightly.schedule.json`, and `shift.out`. Start with [`2026-12-21/README.md`](2026-12-21/README.md). |
| `2026-12-22.jsonl` | Separate live pull-the-plug test log. The filename and `date` fields are the logical `--date 2026-12-22` label; actual timestamps are 21 Dec 2026 UTC. |
| `2026-12-22/` | Evidence bundle for the live pull-the-plug test. See [`2026-12-22/README.md`](2026-12-22/README.md). |
| `manual-tirion-2026-12-20*.json`, `manual-tirion-2026-12-20*.trace.txt` | Manual headless Tirion sessions that fixed the first SonarQube findings on this crew repository (validation before the overnight shift). |
| `shift.out` | Earlier shift stdout/stderr kept from validation. |

Raw evidence hashes (SHA-256):

```text
5486f521ac8a0087f6af31e0e9f99de1cc85783aeebe70ad6ba15120f912ad77  2026-12-21.jsonl
b72090527c191af30217992ed72919d8592b9b4da528247750e5ecf083da4217  2026-12-21/MORNING_REPORT.md
d59cdca245b1692c542a62b0daee94acd41d0bfe67727e1fbeee78e8c83af406  2026-12-22.jsonl
d39a1aa5c48221cd0806b776b5b46736e14c2d06c22d2d350ddfadf046fa36ad  2026-12-22/MORNING_REPORT.md
```

## Known issues in the saved 21 Dec reports

The unedited `2026-12-21/MORNING_REPORT.md` and the derived
`2026-12-21/MORNING_REPORT.regenerated.md` say **"tests failed"** for `sea`
(`AaKUp_LEnoqXZKuEVsea`) and `seq` (`AaKUp_L4noqXZKuEVseq`). That is wrong:
the raw log shows `verify.skipped` (`reason: "no fix commit"`) and
`testsOk: false` is the skipped-verification default. Tests were not run for
those two runs; Tirion exited 1 under the launch code's rule that skipped
verification on any non-zero exit, even though the branch had been committed
and pushed. The Reviewer approved both diffs.

The same reports show only the branch for the two open draft PRs (#5 and #10)
because the saved result files carry `prUrl: null`. The PRs are open as drafts
on `shreepalgoyal/tgen`.

These are renderer defects to fix in code; the saved evidence is not rewritten.
