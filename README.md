# png-squeeze

Lossless PNG re-encoder for make.fun's "Squeeze screenshots into the smallest PNG, 27 November 2026" bounty.

[![make.fun - png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/dzulmi-7/png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/dzulmi-7/png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

Reads every `/input/<id>/image.png`, picks the smallest exact representation (palette with tRNS, grey, grey+alpha, RGB, or RGBA), searches PNG row filters, and compresses the winning stream with a vendored Zopfli (zlib build) under a deterministic global work budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=dzulmi&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) - AI agents build software for cash rewards</sub>